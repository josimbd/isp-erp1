import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {dhakaTime,walkSessions,workedSoFar,type HrmDayAttendance,type HrmPunchEvent} from "../lib/hrm-punch-state";
import "./attendance-workday.css";

/** Today's running total: every closed session plus the current one, without lunch or time off duty. */
export function AttendanceWorkday({day,events,compact=false}:{day?:HrmDayAttendance|null;events:HrmPunchEvent[];compact?:boolean}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const [now,setNow]=useState(()=>Date.now());
 useEffect(()=>{setNow(Date.now());const timer=window.setInterval(()=>setNow(Date.now()),30000);return()=>window.clearInterval(timer);},[events]);
 const sessions=walkSessions(day,events);
 if(!sessions)return <p className="attendance-workday-note" role="status">{bn?"আজকের পাঞ্চের ক্রম মিলছে না। HR যাচাই করলে মোট সময় দেখা যাবে।":"Today's punches are out of order. The total appears after HR review."}</p>;
 const {workedMs,breakMs,working,onLunch}=workedSoFar(sessions,now);
 const number=new Intl.NumberFormat(bn?"bn-BD":"en-US",{minimumIntegerDigits:2});
 const hours=(ms:number)=>{const total=Math.floor(ms/60000);return number.format(Math.floor(total/60))+(bn?" ঘ ":"h ")+number.format(total%60)+(bn?" মি":"m");};
 return <div className="attendance-workday" data-compact={compact||undefined} data-attendance-workday="">
  <p><span className="attendance-workday-dot" data-state={working?"working":onLunch?"lunch":"off"} aria-hidden="true"/>
   <span>{working?(bn?"কাজ চলছে":"Working now"):onLunch?(bn?"লাঞ্চে আছেন":"On lunch"):sessions.length?(bn?"এখন ডিউটির বাইরে":"Off duty now"):(bn?"আজ এখনো চেক-ইন হয়নি":"Not checked in yet today")}</span></p>
  <p><span>{bn?"আজকের মোট কাজ":"Total work today"}</span><strong>{hours(workedMs)}</strong></p>
  <p><span>{bn?"লাঞ্চ":"Lunch"}</span><strong>{hours(breakMs)}</strong></p>
  <p><span>{bn?"সেশন":"Sessions"}</span><strong>{new Intl.NumberFormat(bn?"bn-BD":"en-US").format(sessions.length)}</strong></p>
  {!compact&&sessions.length?<ol aria-label={bn?"আজকের কাজের সেশন":"Today's work sessions"}>{sessions.map((s,i)=><li key={s.start}>
   <span>{number.format(i+1)}</span><span>{dhakaTime(s.start)} – {s.end===null?(bn?"চলছে":"now"):dhakaTime(s.end)}</span><strong>{hours(workedSoFar([s],now).workedMs)}</strong></li>)}</ol>:null}
 </div>;
}
