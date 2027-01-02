export type HrmDayAttendance={check_in:string|null;check_out:string|null};
export type HrmPunchEvent={punch_type:string;processing_status:string;occurred_at?:string|null};
export type HrmPunchName="check_in"|"check_out"|"break_start"|"break_end";
export type WorkSession={start:number;end:number|null;breakMs:number;lunchFrom:number|null};
/** Pairs verified punches into sessions. Old daily endpoints are used only for a
 * legacy day without the matching event type. Null means the order needs HR review. */
export function walkSessions(day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[]):WorkSession[]|null{
 const verified=events.filter(e=>e.processing_status==="processed").map(e=>({kind:e.punch_type,time:Date.parse(e.occurred_at||"")}));
 for(const [kind,value] of [["check_in",day?.check_in],["check_out",day?.check_out]] as const)if(value&&!verified.some(e=>e.kind===kind))verified.push({kind,time:Date.parse(value)});
 if(verified.some(e=>!Number.isFinite(e.time)))return null;
 verified.sort((a,b)=>a.time-b.time);
 const sessions:WorkSession[]=[];
 let previous:{kind:string;time:number}|null=null;
 for(const e of verified){
  if(previous?.kind===e.kind&&e.time-previous.time<=60000)continue;
  if(previous&&e.time<=previous.time)return null;
  previous=e;
  const last=sessions[sessions.length-1],current=last&&last.end===null?last:null;
  if(e.kind==="check_in"&&!current)sessions.push({start:e.time,end:null,breakMs:0,lunchFrom:null});
  else if(e.kind==="check_out"&&current&&current.lunchFrom===null)current.end=e.time;
  else if(e.kind==="break_start"&&current&&current.lunchFrom===null)current.lunchFrom=e.time;
  else if(e.kind==="break_end"&&current&&current.lunchFrom!==null){current.breakMs+=e.time-current.lunchFrom;current.lunchFrom=null;}
  else return null;
 }
 return sessions;
}
/** Work so far today: closed sessions plus the running one, without lunch or off-duty gaps. */
export function workedSoFar(sessions:WorkSession[],now:number){
 let workedMs=0,breakMs=0;
 for(const s of sessions){
  const until=s.end??Math.max(s.start,s.lunchFrom??now);
  workedMs+=Math.max(0,until-s.start-s.breakMs);
  breakMs+=s.breakMs+(s.lunchFrom===null?0:Math.max(0,now-s.lunchFrom));
 }
 const last=sessions[sessions.length-1];
 return {workedMs,breakMs,working:last?.end===null&&last.lunchFrom===null,onLunch:last?.end===null&&last.lunchFrom!==null};
}
/** Repeated daily shifts: pending evidence blocks a new punch until HR reviews it. */
function kioskAvailability(day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[]){
 const closed={check_in:false,check_out:false,break_start:false,break_end:false};
 if(events.some(e=>e.processing_status==="pending"))return closed;
 const sessions=walkSessions(day,events);
 if(!sessions)return closed;
 const last=sessions[sessions.length-1],open=last?.end===null,lunch=open&&last.lunchFrom!==null;
 return {check_in:!open,check_out:open&&!lunch,break_start:open&&!lunch,break_end:lunch};
}
/** Four controls are always rendered. The backend is authoritative; this determines disabled state only. */
export function allowedPunches(day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[],sharedKiosk=false){
 if(sharedKiosk)return kioskAvailability(day,events);
 const valid=events.filter(e=>e.processing_status==="processed"||e.processing_status==="pending");
 const happened=(p:HrmPunchName)=>valid.some(e=>e.punch_type===p);
 const doneIn=Boolean(day?.check_in)||happened("check_in");
 const doneOut=Boolean(day?.check_out)||happened("check_out");
 const startedLunch=happened("break_start");
 const finishedLunch=happened("break_end");
 const underReview=valid.some(e=>e.processing_status==="pending");
 const canContinue=Boolean(day?.check_in)&&!underReview&&!doneOut;
 return {
  check_in:!doneIn&&!doneOut&&!underReview,
  break_start:canContinue&&!startedLunch,
  break_end:canContinue&&startedLunch&&!finishedLunch,
  check_out:canContinue&&(!startedLunch||finishedLunch)
 } as const;
}

/** Short verified statuses displayed inside all four visible attendance buttons. */
export function punchButtonStatus(punch:HrmPunchName,day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[],sharedKiosk=false){
 if(sharedKiosk){if(events.some(e=>e.processing_status==='pending'))return {label:'Awaiting Review',kind:'locked'} as const;return kioskAvailability(day,events)[punch]?{label:'Ready',kind:'ready'} as const:{label:'Not Yet',kind:'locked'} as const;}
 const completed=events.filter(e=>e.processing_status==="processed");
 const done=(p:HrmPunchName)=>completed.some(e=>e.punch_type===p);
 const labels:Record<HrmPunchName,string>={check_in:"Check In",check_out:"Check Out",break_start:"Lunch Out",break_end:"Lunch In"};
 const title=labels[punch];
 const confirmed=punch==="check_in"?Boolean(day?.check_in)||done(punch)
  :punch==="check_out"?Boolean(day?.check_out)||done(punch):done(punch);
 if(confirmed)return {label:"Today "+title+" Done",kind:"done"} as const;
 if(events.some(e=>e.punch_type===punch&&e.processing_status==="pending"))return {label:"Pending Review",kind:"pending"} as const;
 const available=allowedPunches(day,events);
 if(available[punch])return {label:"Ready",kind:"ready"} as const;
 if(Boolean(day?.check_out)||done("check_out"))return {label:punch==="break_start"||punch==="break_end"?"Not Taken":"Shift Closed",kind:"locked"} as const;
 if(events.some(e=>e.processing_status==="pending"))return {label:"Awaiting Review",kind:"locked"} as const;
 if(punch==="check_out"&&done("break_start")&&!done("break_end"))return {label:"Lunch In First",kind:"locked"} as const;
 return {label:"Not Yet",kind:"locked"} as const;
}

export function dhakaTime(time:number){return new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Dhaka",hour:"2-digit",minute:"2-digit",hour12:true}).format(new Date(time));}
/** Time-of-day in Bangladesh, derived from a verified event or reconciled daily record only. */
export function verifiedPunchTime(punch:HrmPunchName,day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[],latest=false):string|null{
 const matching=events.filter(e=>e.punch_type===punch&&e.processing_status==="processed"&&e.occurred_at)
  .map(e=>e.occurred_at as string).sort();
 let stamp=matching.length?(latest||punch==="check_out"||punch==="break_end"?matching[matching.length-1]:matching[0]):null;
 if(!stamp&&punch==="check_in")stamp=day?.check_in||null;
 if(!stamp&&punch==="check_out")stamp=day?.check_out||null;
 if(!stamp)return null;
 const parsed=Date.parse(stamp);
 if(!Number.isFinite(parsed))return null;
 return dhakaTime(parsed);
}

/** Bangladesh business day boundary, independent of the browser device timezone. */
export function bdWorkDate(instantMs:number):string{return new Date(instantMs+6*3600000).toISOString().slice(0,10);}
