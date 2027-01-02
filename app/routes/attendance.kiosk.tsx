import {useEffect,useState,type FormEvent} from "react";
import {useLoaderData} from "react-router";
import type {LoaderFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {kioskRoster} from "../lib/hrm-kiosk-pin.server";
import {resolveKioskDevice} from "../lib/hrm-shared-kiosk.server";
import {AttendanceWorkday} from "../components/AttendanceWorkday";
import {punchForm} from "../lib/attendance-capture";
import type {HrmDayAttendance,HrmPunchEvent,HrmPunchName} from "../lib/hrm-punch-state";
import {useUiLanguage} from "../lib/use-ui-language";
import "../components/attendance-kiosk.css";

const noStore={"Cache-Control":"private, no-store"};
export const meta=()=>[{title:"Attendance kiosk"},{name:"robots",content:"noindex"}];
export const headers=()=>noStore;
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 try{
  const kiosk=await resolveKioskDevice(env,request);
  if(!kiosk)return {ready:false,pinRequired:false,members:[]};
  const {pinRequired,members}=await kioskRoster(env,kiosk);
  return {ready:true,pinRequired,members:members.map(({id,name,has_pin})=>({id,name,has_pin}))};
 }catch{return {ready:false,pinRequired:false,members:[]};}
}
type Member={id:number;name:string;has_pin:boolean};
type Current={staff:{id:number;name:string};attendance:HrmDayAttendance|null;events:HrmPunchEvent[];allowed:Record<HrmPunchName,boolean>};
const punches:[HrmPunchName,string,string][]=[["check_in","Check In","চেক ইন"],["break_start","Lunch Out","লাঞ্চ আউট"],["break_end","Lunch In","লাঞ্চ ইন"],["check_out","Check Out","চেক আউট"]];
const IDLE_MS=60000;

export default function AttendanceKiosk(){
 const {ready,pinRequired,members}=useLoaderData<typeof loader>() as {ready:boolean;pinRequired:boolean;members:Member[]};
 const {t,language,toggle}=useUiLanguage(),bn=language==="bn";
 const [search,setSearch]=useState(""),[chosen,setChosen]=useState<Member|null>(null),[pin,setPin]=useState(""),[current,setCurrent]=useState<Current|null>(null);
 const [busy,setBusy]=useState<HrmPunchName|"open"|null>(null),[error,setError]=useState(""),[done,setDone]=useState("");
 const reset=()=>{setChosen(null);setPin("");setCurrent(null);setSearch("");setError("");setDone("");};
 // The next employee must never inherit an open attendance screen or typed PIN.
 useEffect(()=>{
  if(busy||(!current&&!chosen&&!pin))return;
  const timer=window.setTimeout(reset,done?6000:IDLE_MS);
  return()=>window.clearTimeout(timer);
 },[current,chosen,pin,done,busy,error]);
 async function open(member:Member|null,secret:string){
  if(busy)return;
  setBusy("open");setError("");
  try{
   const response=await fetch("/api/hrm/kiosk",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:member?.id??0,pin:secret})});
   const data=await response.json().catch(()=>null) as (Current&{success?:boolean;error?:string})|null;
   if(!response.ok||!data?.success)throw Error(data?.error||"Attendance could not be opened. Please try again.");
   setCurrent(data);
  }catch(e){setError(e instanceof Error?e.message:"Attendance could not be opened. Please try again.");setPin("");}
  finally{setBusy(null);}
 }
 function pick(member:Member){setError("");setPin("");setChosen(member);if(!member.has_pin&&!pinRequired)void open(member,"");}
 async function punch(name:HrmPunchName,label:string){
  if(busy||!current)return;
  setBusy(name);setError("");
  try{
   const body=await punchForm(name,t);
   body.set("staff_id",String(current.staff.id));body.set("pin",pin);
   const response=await fetch("/api/hrm/kiosk",{method:"POST",credentials:"same-origin",cache:"no-store",body});
   const data=await response.json().catch(()=>null) as {success?:boolean;error?:string;requires_review?:boolean}|null;
   if(!response.ok||!data?.success)throw Error(data?.error||"Attendance was not recorded");
   await open({...current.staff,has_pin:false},pin);
   setDone(label+" · "+(data.requires_review?(bn?"HR যাচাইয়ের জন্য জমা হয়েছে":"Sent for HR review"):(bn?"সংরক্ষণ হয়েছে":"Saved")));
  }catch(e){setError(e instanceof Error?e.message:"Attendance was not recorded");}
  finally{setBusy(null);}
 }
 const submitPin=(event:FormEvent)=>{event.preventDefault();void open(chosen,pin);};
 const shown=members.filter(m=>m.name.toLowerCase().includes(search.trim().toLowerCase())||String(m.id)===search.trim());
 return <main className="kiosk">
  <header><h1>{bn?"হাজিরা কিয়স্ক":"Attendance Kiosk"}</h1><button type="button" className="btn-3d" data-variant="plain" onClick={toggle}>{bn?"English":"বাংলা"}</button></header>
  {!ready?<section className="kiosk-card"><h2>{bn?"এই ব্রাউজারটি কিয়স্ক হিসেবে নিবন্ধিত নয়":"This browser is not a registered kiosk"}</h2><p>{bn?"Admin অ্যাকাউন্ট দিয়ে HR → Device Attendance Enrollment থেকে এই ব্রাউজারটি নিবন্ধন করুন।":"Ask Admin to register this browser from HR → Device Attendance Enrollment."}</p><a className="btn-3d" href="/modules/hrm-device-enrollment">{bn?"কিয়স্ক সেটআপ":"Kiosk setup"}</a></section>
  :current?<section className="kiosk-card" aria-live="polite">
   <h2>{bn?"স্বাগতম, ":"Welcome, "}{current.staff.name}</h2>
   <AttendanceWorkday day={current.attendance} events={current.events}/>
   <div className="kiosk-punches">{punches.map(([name,en,label])=><button key={name} type="button" className="btn-3d" data-punch={name} disabled={Boolean(busy)||Boolean(done)||!current.allowed[name]} onClick={()=>void punch(name,bn?label:en)}>{busy===name?(bn?"যাচাই হচ্ছে…":"Verifying…"):bn?label:en}</button>)}</div>
   <p className="kiosk-hint">{bn?"পাঞ্চের সময় সেলফি ও অফিসের লোকেশন যাচাই হবে।":"A selfie and the office location are verified with each punch."}</p>
   {done?<p role="status" className="kiosk-done">{done}</p>:null}
   {error?<p role="alert" className="kiosk-error">{t(error)}</p>:null}
   <button type="button" className="btn-3d" data-variant="plain" disabled={Boolean(busy)} onClick={reset}>{bn?"শেষ · পরের কর্মী":"Done · Next employee"}</button>
  </section>
  :<div className="kiosk-choose">
   <section className="kiosk-card"><h2>{chosen?chosen.name:bn?"PIN দিয়ে হাজিরা":"Use your PIN"}</h2>
    <form onSubmit={submitPin}><label>{bn?"কিয়স্ক PIN":"Kiosk PIN"}<input type="password" name="kiosk-pin" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" minLength={4} maxLength={8} required value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,""))}/></label>
     <button type="submit" className="btn-3d" data-variant="plum" disabled={Boolean(busy)||pin.length<4}>{busy?(bn?"অপেক্ষা করুন…":"Please wait…"):bn?"এগিয়ে যান":"Continue"}</button>
     {chosen?<button type="button" className="btn-3d" data-variant="plain" onClick={reset}>{bn?"নাম পরিবর্তন":"Change name"}</button>:null}</form>
    {error?<p role="alert" className="kiosk-error">{t(error)}</p>:null}
   </section>
   <section className="kiosk-card"><h2>{bn?"অথবা নিজের নাম বেছে নিন":"Or choose your name"}</h2>
    <label>{bn?"নাম বা Staff ID খুঁজুন":"Search name or Staff ID"}<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    <ul>{shown.map(m=><li key={m.id}><button type="button" className="btn-3d" data-variant="plain" aria-pressed={chosen?.id===m.id} disabled={Boolean(busy)} onClick={()=>pick(m)}><span>{m.name}</span><small>#{m.id}{m.has_pin||pinRequired?" · PIN":""}</small></button></li>)}</ul>
    {!shown.length?<p className="kiosk-hint">{bn?"কোনো অনুমোদিত কর্মী পাওয়া যায়নি।":"No authorized employee found."}</p>:null}
   </section></div>}
 </main>;
}
