import {useEffect,useId,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {allowedPunches,punchButtonStatus,verifiedPunchTime,bdWorkDate,type HrmPunchName} from "../lib/hrm-punch-state";
import StaffSelfSummary from "./StaffSelfSummary";
type Attendance={id:number;date:string;check_in:string|null;check_out:string|null;status:string;gross_hours:number;break_minutes:number;work_hours:number;overtime_hours:number};
type Punch={id:number;occurred_at:string;punch_type:string;source:string;processing_status:string};
type AttendanceResponse={success?:boolean;sharedKiosk?:boolean;multiShift?:boolean;allowedToday?:Record<HrmPunchName,boolean>;error?:string;attendance?:Attendance[];punches?:Punch[];location?:string;location_verification?:string;gps_accuracy_m?:number;requires_review?:boolean;review_queued?:boolean};
async function readAttendanceResponse(response:Response):Promise<AttendanceResponse|null> {
 const data:unknown=await response.json().catch(()=>null);
 return data && typeof data==="object" && "success" in data && typeof data.success==="boolean" ? data as AttendanceResponse : null;
}
const punchIcon:Record<HrmPunchName,string>={
 check_in:"M13 4h6v16h-6 M3 12h11 m-4-4 4 4-4 4",
 check_out:"M10 4H4v16h6 M9 12h12 m-4-4 4 4-4 4",
 break_start:"M4 9h12v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z M16 9h2a3 3 0 1 1 0 6h-2 M3 21h16 M7 3v3 m4-3v3",
 break_end:"M4 10a8 8 0 1 1 0 5 M4 4v6h6 M12 8v5l3 2"
};
const todayDhaka=()=>bdWorkDate(Date.now());
const localMonth=()=>todayDhaka().slice(0,7);
const pane:React.CSSProperties={background:"white",border:"1px solid #dfe7ee",borderRadius:13,padding:18};
const btn:React.CSSProperties={border:0,borderRadius:9,padding:"12px 16px",color:"white",fontWeight:750,cursor:"pointer",fontSize:14};
export default function MyMobileAttendance({compact=false,onRecorded}:{compact?:boolean;onRecorded?:()=>void}={}){
 const {t,language}=useUiLanguage();
 const punchId=useId();
 const [month,setMonth]=useState(localMonth),[workDate,setWorkDate]=useState(todayDhaka),[attendance,setAttendance]=useState<Attendance[]>([]),[punches,setPunches]=useState<Punch[]>([]);
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[ready,setReady]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [multi,setMulti]=useState(false),[todayAllowed,setTodayAllowed]=useState<Record<HrmPunchName,boolean>|null>(null);
 const [sharedKiosk,setSharedKiosk]=useState(false);
 const [summaryRevision,setSummaryRevision]=useState(0);
 const [activePunch,setActivePunch]=useState<HrmPunchName|null>(null);
 async function reload(){
  setLoading(true);setReady(false);setError("");
  try{
   const r=await fetch("/api/hrm/attendance?month="+encodeURIComponent(month),{headers:{Accept:"application/json"},credentials:"same-origin",cache:"no-store"});
   const data=await readAttendanceResponse(r);
   if(!r.ok||!data?.success)throw Error(r.status===403?t("HRM Attendance permission is not enabled for your Staff role. Ask Admin to grant hrm.attendance.self."):data?.error||t("Could not load attendance"));
   setMulti(data.multiShift===true);setTodayAllowed(data.allowedToday||null);setSharedKiosk(data.sharedKiosk===true);setAttendance(Array.isArray(data.attendance)?data.attendance:[]);setPunches(Array.isArray(data.punches)?data.punches:[]);setReady(true);setError("");
  }catch(e){setError(e instanceof Error?e.message:t("Could not load attendance"));setSharedKiosk(false);setMulti(false);setTodayAllowed(null);setAttendance([]);setPunches([]);setReady(false);}
  finally{setLoading(false);}
 }
 useEffect(()=>{void reload();},[month,workDate]);
 // Today is a Bangladesh calendar day, not a 24-hour disable timeout.
 // On midnight (even across month boundaries) invalidate yesterday's button state,
 // move the report month forward and re-fetch current-day punches.
 useEffect(()=>{
  const checkDay=()=>{
   const next=todayDhaka();
   if(next!==workDate){
    setReady(false);setNotice("");
    setWorkDate(next);
    setMonth(next.slice(0,7));
   }
  };
  const timer=window.setInterval(checkDay,15000);
  const whenVisible=()=>{if(document.visibilityState==="visible")checkDay();};
  window.addEventListener("focus",checkDay);
  document.addEventListener("visibilitychange",whenVisible);
  return()=>{window.clearInterval(timer);window.removeEventListener("focus",checkDay);document.removeEventListener("visibilitychange",whenVisible);};
 },[workDate]);
 // A real user click initiates a fresh camera permission request and one frame capture.
 // No background camera, stored browser selfie or separate Open Camera / Capture buttons.
 async function captureFreshSelfie():Promise<{blob:Blob;capturedAt:number}>{
  if(!navigator.mediaDevices?.getUserMedia)throw Error(t("Front camera is unavailable on this device."));
  let stream:MediaStream|null=null;
  const video=document.createElement("video");
  video.muted=true;video.playsInline=true;video.autoplay=true;
  try{
   stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});
   video.srcObject=stream;
   await video.play();
   for(let n=0;n<20&&(!video.videoWidth||!video.videoHeight);n++){
    await new Promise<void>(resolve=>setTimeout(resolve,100));
   }
   if(!video.videoWidth||!video.videoHeight)throw Error(t("Front camera is not ready; please try again."));
   await new Promise<void>(resolve=>setTimeout(resolve,250));
   const canvas=document.createElement("canvas"),scale=Math.min(1,640/video.videoWidth);
   canvas.width=Math.max(1,Math.floor(video.videoWidth*scale));
   canvas.height=Math.max(1,Math.floor(video.videoHeight*scale));
   const context=canvas.getContext("2d");
   if(!context)throw Error(t("Camera capture is unavailable."));
   context.drawImage(video,0,0,canvas.width,canvas.height);
   const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error(t("Could not take a selfie."))),"image/jpeg",0.75));
   if(blob.size<1000||blob.size>650000)throw Error(t("Selfie image must be a valid JPEG between 1 KB and 650 KB. Please try again."));
   return {blob,capturedAt:Date.now()};
  }finally{
   stream?.getTracks().forEach(track=>track.stop());
   video.pause();video.srcObject=null;
  }
 }
 function coords():Promise<GeolocationPosition>{
  return new Promise((resolve,reject)=>{
   if(!navigator.geolocation){reject(Error(t("Mobile GPS is unavailable.")));return;}
   navigator.geolocation.getCurrentPosition(resolve,error=>{
    if(error.code===error.PERMISSION_DENIED){reject(error);return;}
    navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:false,maximumAge:60000,timeout:20000});
   },{enableHighAccuracy:true,maximumAge:0,timeout:15000});
  });
 }
 async function submit(punch:HrmPunchName){
  if(busy)return;
  // A tab left open overnight cannot submit with yesterday's stale enabled state.
  if(todayDhaka()!==workDate){setReady(false);setWorkDate(todayDhaka());setMonth(localMonth());return;}
  setBusy(true);setActivePunch(punch);setError("");setNotice("");
  try{
   const {blob,capturedAt}=await captureFreshSelfie();
   const fix=await coords();
   const body=new FormData();
   body.set("punch_type",punch);body.set("latitude",String(fix.coords.latitude));body.set("longitude",String(fix.coords.longitude));
   body.set("accuracy",String(fix.coords.accuracy));body.set("position_timestamp",String(fix.timestamp));
   body.set("selfie_captured_at",String(capturedAt));body.set("selfie",new File([blob],"attendance-selfie.jpg",{type:"image/jpeg"}));
   const r=await fetch("/api/hrm/attendance",{method:"POST",headers:{Accept:"application/json"},credentials:"same-origin",cache:"no-store",body});
   const data=await readAttendanceResponse(r);
   if(!data||typeof data!=="object")throw Error(r.redirected?t("Your staff session may have expired. Sign in again and retry."):t("Attendance server returned an unreadable response. Try again."));
   if(!r.ok||!data.success){const message=String(data.error||"");if(message.startsWith("আজকের Mobile GPS "))throw Error("Today’s Mobile GPS punch is already recorded. The device punch remains in separate history.");throw Error(message||"Attendance was not recorded");}
   const punchLabel=punch==="check_in"?t("Check In"):punch==="check_out"?t("Check Out"):punch==="break_start"?t("Lunch Out"):t("Lunch In");
   const gpsNotice=data.location_verification==="approximate"?(language==="bn"?"আনুমানিক GPS ±":"Approximate GPS ±")+Math.round(Number(data.gps_accuracy_m||0))+" m":"";
   setNotice((data.requires_review?punchLabel+" · "+t(data.review_queued===false?"Summary not confirmed. Contact HR before retrying.":"HR review pending"):punchLabel+" · "+t("Saved"))+(data.location?" · "+data.location:"")+(gpsNotice?" · "+gpsNotice:""));
   setSummaryRevision(value=>value+1);
   await reload();onRecorded?.();
  }catch(e){setError(e instanceof Error?e.message:t("Camera/GPS verification failed. Allow access and retry."));}
  finally{setBusy(false);setActivePunch(null);}
 }
 const today=workDate;
 const todayRow=attendance.find(row=>row.date===today);
 const todaysEvents=punches.filter(p=>p.occurred_at.slice(0,10)===today);
 const availability=todayAllowed||allowedPunches(todayRow,todaysEvents,multi||sharedKiosk);
 const controls=[
  {name:"check_in" as const,label:"Check In",color:"#07836f"},
  {name:"check_out" as const,label:"Check Out",color:"#234963"},
  {name:"break_start" as const,label:"Lunch Out",color:"#ac6b20"},
  {name:"break_end" as const,label:"Lunch In",color:"#216b86"}
 ];
 const Container=compact?"div":"main";
 return <Container className={compact?"jbd-punch-controls":undefined} style={{maxWidth:1050,width:"100%",margin:compact?"0":"0 auto",display:"grid",gap:compact?10:15,color:"#173047"}}>
   {!compact?<header><div style={{fontSize:12,color:"#64748b"}}>JupiterBD ERP / {t("HR & Payroll")} / {t("Staff Self Service")}</div><h1 style={{fontSize:25,margin:"5px 0"}}>{t("My Mobile Attendance")}</h1></header>:null}
   <section aria-label={t("My daily attendance punches")} style={{...pane,padding:compact?12:18}}>
    {!compact?<h2 style={{fontSize:18,margin:"0 0 10px"}}>{t("My Attendance")}</h2>:null}
    <div style={{display:"grid",gridTemplateColumns:compact?"repeat(auto-fit,minmax(120px,1fr))":"repeat(2,minmax(0,1fr))",gap:9}}>
     {controls.map(control=>{
      const enabled=ready&&!loading&&!busy&&workDate===todayDhaka()&&month===localMonth()&&availability[control.name];
      const status=ready?punchButtonStatus(control.name,todayRow,todaysEvents,multi||sharedKiosk):{label:t(loading?"Loading…":"Unavailable"),kind:"locked" as const};
      const recordedTime=ready&&status.kind==="done"?verifiedPunchTime(control.name,todayRow,todaysEvents):null;
      const verifying=busy&&activePunch===control.name;
      const detail=compact&&status.kind==="done"?[t("Recorded"),recordedTime].filter(Boolean).join(" · "):t(status.label);
      const statusId=punchId+"-"+control.name;
      return <button key={control.name} data-punch={control.name} data-state={status.kind} type="button" aria-label={t(control.label)} aria-describedby={statusId}
       disabled={!enabled} aria-disabled={!enabled} onClick={()=>void submit(control.name)}
       style={compact?undefined:{...btn,background:control.color,opacity:enabled?1:0.68,cursor:enabled?"pointer":"not-allowed",minHeight:74,padding:"10px 8px",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:3,textAlign:"center"}}>
       {compact && <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={punchIcon[control.name]}/></svg>}
       <span className="jbd-punch-label" style={compact?undefined:{fontSize:14,fontWeight:800,lineHeight:1.15}}>{!compact&&verifying?t("Verifying…"):t(control.label)}</span>
       <span className="jbd-punch-detail" id={statusId} aria-live="polite" style={compact?undefined:{fontSize:10.5,fontWeight:status.kind==="done"?800:600,letterSpacing:".01em",lineHeight:1.2,opacity:0.94}}>{verifying?t("Verifying…"):detail}</span>
       {!compact&&recordedTime?<span style={{fontSize:11,fontWeight:800,lineHeight:1.2,opacity:0.97}}>{recordedTime}</span>:null}
      </button>;
     })}
    </div>
    {error?<p role="alert" style={{margin:"8px 0 0",padding:compact?9:12,border:"1px solid #edb7b7",borderRadius:8,background:"#fff7f7",color:"#a12626",fontSize:12,lineHeight:1.45,overflowWrap:"anywhere"}}>{t(error)}</p>:null}
    {notice?<p role="status" style={{margin:"8px 0 0",padding:compact?9:12,border:"1px solid #aedfca",borderRadius:8,background:"#f3fff8",color:"#087443",fontSize:12,lineHeight:1.45,overflowWrap:"anywhere"}}>{t(notice)}</p>:null}
    {loading?<p role="status" style={{fontSize:12,color:"#64748b",margin:"8px 0 0"}}>{t("Loading today's attendance…")}</p>:null}
    {!loading&&!ready?<button type="button" onClick={()=>void reload()} style={{...btn,marginTop:8,padding:"8px 12px",background:"#234963",fontSize:12}}>{language==="bn"?"আবার চেষ্টা করুন":"Retry"}</button>:null}
    {!compact&&!loading&&month!==localMonth()?<p role="status" style={{fontSize:12,color:"#64748b"}}>{t("Select the current month to record today's punch. Buttons are disabled when viewing a past month.")}</p>:null}
    {!compact&&!loading&&todayRow?.check_out?<p role="status" style={{fontSize:12,color:"#087443",margin:"8px 0 0"}}>{t("Today's check-out is complete. All four buttons remain disabled.")}</p>:null}
    {sharedKiosk&&<div data-erp-style="attendance-kiosk-handoff">
      <p role="status">{language==="bn"?"শেয়ার্ড কিয়স্ক। পরের কর্মীকে দেওয়ার আগে নিজের অ্যাকাউন্ট থেকে সাইন আউট করুন।":"Shared kiosk mode · Sign out of your account before handing this browser to the next employee."}</p>
      <form method="post" action="/api/logout"><button type="submit" disabled={busy}>{language==="bn"?"সাইন আউট করে পরের কর্মীকে দিন":"Sign out for next employee"}</button></form>
    </div>}
    {!compact&&!loading&&!todayRow?.check_out&&todaysEvents.some(p=>p.processing_status==="pending")?<p role="status" style={{fontSize:12,color:"#a16207",margin:"8px 0 0"}}>{t("Previous punch is pending HR review. New punches stay disabled until it is approved.")}</p>:null}
   </section>
   {!compact?<section style={{display:"grid",gap:11}}>
    <div style={{...pane,display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}>
     <h2 style={{fontSize:17,margin:0}}>{t("My Daily & Monthly Report")}</h2>
     <input type="month" aria-label={t("My attendance report month")} value={month} onChange={e=>setMonth(e.target.value)}
      style={{padding:"9px 12px",borderRadius:8,border:"1px solid #cedbe5",minWidth:0}}/>
    </div>
    <StaffSelfSummary month={month} refreshRevision={summaryRevision}/>
    <div style={{display:"flex",gap:12,flexWrap:"wrap",fontSize:13}}>
     <a href="/modules/hrm-attendance-history" style={{color:"#136892",fontWeight:700}}>{t("My GPS / Selfie History")}</a>
     <a href="/modules/leave" style={{color:"#136892",fontWeight:700}}>{t("My Leave Requests")}</a>
    </div>
   </section>:null}
  </Container>;
}
