import {MIXED_ATTENDANCE_SETTING,readMixedAttendanceSeconds} from "./hrm-mixed-attendance";
type Punch={occurred_at:string;punch_type:string;source:string};
const isoTime=(s:string|null|undefined)=>{const v=s?Date.parse(s):NaN;return Number.isFinite(v)?v:null;};
const bdStamp=(ms:number)=>new Date(ms+6*3600000).toISOString().replace("Z","+06:00");
export function bdDateFromInstant(value:string):string|null{
 const timestamp=Date.parse(value);
 return Number.isFinite(timestamp)?new Date(timestamp+6*3600000).toISOString().slice(0,10):null;
}

type DayEndpoints={check_in:string|null;check_out:string|null};
type AttendanceTotals={ok:true;checkIn:number;checkOut:number|null;grossHours:number;breakMinutes:number;workHours:number;breakOpen:boolean;completedShifts:number};
type AttendanceReview={ok:false;reason:string};
/** Only closed, verified work intervals count toward accumulated work. Never
 * charge the interval between check-out and the next check-in as worked time.
 * A short duplicate from a second device is harmless; ambiguous longer
 * repeated or out-of-order evidence requires HR review, not guessed hours.
 * Legacy daily endpoints are used only when the matching event type is absent.
 */
export function summarizeVerifiedAttendance(events:readonly Pick<Punch,"occurred_at"|"punch_type">[],legacy?:DayEndpoints|null):AttendanceTotals|AttendanceReview{
 const sequence:{time:number;kind:string}[]=[];
 for(const e of events){
  const time=isoTime(e.occurred_at);
  if(time===null||!["check_in","check_out","break_start","break_end"].includes(e.punch_type))return {ok:false,reason:"Invalid verified attendance timestamp or punch"};
  sequence.push({time,kind:e.punch_type});
 }
 for(const [kind,stamp] of [["check_in",legacy?.check_in],["check_out",legacy?.check_out]] as const){
  if(!sequence.some(e=>e.kind===kind)&&stamp){const time=isoTime(stamp);if(time===null)return {ok:false,reason:"Invalid legacy attendance timestamp"};sequence.push({time,kind});}
 }
 sequence.sort((a,b)=>a.time-b.time);
 let first:number|null=null,open:number|null=null,lastOut:number|null=null,breakStart:number|null=null,previous:{time:number;kind:string}|null=null;
 let gross=0,breaks=0,shiftBreaks=0,completed=0;
 for(const p of sequence){
  // Devices may report a second observation of the same physical punch.
  if(previous?.kind===p.kind&&p.time-previous.time<=60000)continue;
  if(previous&&p.time<=previous.time)return {ok:false,reason:"Ambiguous simultaneous attendance punches"};
  previous=p;
  if(p.kind==="check_in"){
   if(open!==null||breakStart!==null)return {ok:false,reason:"Unpaired repeated check-in"};
   open=p.time;first??=p.time;shiftBreaks=0;
  }else if(p.kind==="break_start"){
   if(open===null||breakStart!==null)return {ok:false,reason:"Lunch Out requires an open shift"};
   breakStart=p.time;
  }else if(p.kind==="break_end"){
   if(open===null||breakStart===null||p.time<=breakStart)return {ok:false,reason:"Unpaired or out-of-order lunch punch"};
   shiftBreaks+=p.time-breakStart;breakStart=null;
  }else if(p.kind==="check_out"){
   if(open===null||breakStart!==null||p.time<=open)return {ok:false,reason:"Check-out requires an open shift and closed lunch"};
   gross+=p.time-open;breaks+=shiftBreaks;completed++;lastOut=p.time;open=null;shiftBreaks=0;
  }
 }
 if(first===null)return {ok:false,reason:"No verified check-in"};
 if(gross>86400000||breaks>gross)return {ok:false,reason:"Invalid accumulated attendance duration"};
 return {ok:true,checkIn:first,checkOut:open===null?lastOut:null,grossHours:gross/3600000,breakMinutes:breaks/60000,workHours:(gross-breaks)/3600000,breakOpen:breakStart!==null,completedShifts:completed};
}
/** Mixed ordinary sources can observe one shift more than once. Only collapse
 * repeated endpoints in a single shift when each repeated direction is
 * supported by both GPS and an enrolled device. Genuine separate shifts,
 * malformed lunch sequences, device-only and kiosk evidence stay strict.
 */
function summarizeMixedOrdinaryAttendance(events:readonly (Punch&{device_id:number|null})[],current:DayEndpoints|null,toleranceMs:number):AttendanceTotals|AttendanceReview|undefined {
 const endpoints=events.filter(e=>e.punch_type==="check_in"||e.punch_type==="check_out");
 const gps=(e:Punch&{device_id:number|null})=>e.source==="Mobile GPS"&&e.device_id===null;
 const device=(e:Punch&{device_id:number|null})=>e.source!=="Mobile GPS"&&e.device_id!==null;
 if(endpoints.some(e=>isoTime(e.occurred_at)===null||(!gps(e)&&!device(e))))return;
 endpoints.sort((a,b)=>Date.parse(a.occurred_at)-Date.parse(b.occurred_at));
 const ins=endpoints.filter(e=>e.punch_type==="check_in"),outs=endpoints.filter(e=>e.punch_type==="check_out");
 if(!ins.length||(outs.length>0&&Date.parse(ins.at(-1)!.occurred_at)>=Date.parse(outs[0].occurred_at)))return;
 if(ins.length<=1&&outs.length<=1)return;
 if([ins,outs].some(group=>group.length>1&&(!group.some(gps)||!group.some(device))))return;
 // Bound the entire repeated direction, not only neighbor-to-neighbor gaps.
 if([ins,outs].some(group=>group.length>1&&Date.parse(group.at(-1)!.occurred_at)-Date.parse(group[0].occurred_at)>toleranceMs))
  return {ok:false,reason:"Mixed-source punches are too far apart to verify a single shift"};
 const first=ins[0],last=outs.at(-1);
 return summarizeVerifiedAttendance(events.filter(e=>e.punch_type==="check_in"?e===first:e.punch_type==="check_out"?e===last:true),current);
}

/**
 * One staff/date = one canonical payroll attendance day. Preserve raw events,
 * approved/paid payroll locks and explicit HR leave/absence decisions.
 */
export async function reconcileAttendanceDay(db:D1Database,staffId:number,day:string){
 const {results}=await db.prepare("SELECT occurred_at,punch_type,source,id,device_id, CASE WHEN source='Mobile GPS' AND device_id IS NOT NULL AND json_valid(raw_payload_json) THEN json_extract(raw_payload_json,'$.origin')='shared_browser_kiosk' AND json_extract(raw_payload_json,'$.kiosk_device_id')=device_id ELSE 0 END AS kiosk_punch FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=? ORDER BY occurred_at,id").bind(staffId,day).all<Punch&{id:number;device_id:number|null;kiosk_punch:0|1|null}>();
 const valid=results||[];
 const latest=valid.reduce((max,row)=>Math.max(max,Number(row.id)||0),0);
 const reviewSnapshot={eventCount:valid.length,latestEventId:latest};
 const current=await db.prepare("SELECT id,check_in,check_out,status FROM employee_attendance WHERE staff_id=? AND date=?").bind(staffId,day).first<{id:number;check_in:string|null;check_out:string|null;status:string}>();
 const locked=await db.prepare("SELECT 1 AS locked FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(staffId,day.slice(0,7)).first();
 if(locked)return {reconciled:false,locked:true,needsReview:true,reason:"Approved or paid payroll is locked",...reviewSnapshot};
 if(current&&["absent","leave","on_leave"].includes(String(current.status||"").toLowerCase()))
  return {reconciled:false,locked:false,needsReview:true,reason:"An existing leave/absence entry requires HR review",...reviewSnapshot};
 let totals=summarizeVerifiedAttendance(valid,current),appliedTolerance=0;
 if(!totals.ok&&!valid.some(e=>e.kiosk_punch===1)){
  const seconds=await readMixedAttendanceSeconds(db);
  if(seconds>0){const mixed=summarizeMixedOrdinaryAttendance(valid,current,seconds*1000);if(mixed){totals=mixed;if(mixed.ok)appliedTolerance=seconds;}}
 }
 if(!totals.ok)return {reconciled:false,locked:false,needsReview:true,reason:totals.reason,...reviewSnapshot};
 const {grossHours,breakMinutes,workHours,checkIn,checkOut,breakOpen,completedShifts}=totals;
 const rule=await db.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>();
 const overtime=Math.max(0,workHours-Math.max(1,Number(rule?.standard_work_hours||8)));
 const stampedIn=bdStamp(checkIn),stampedOut=checkOut===null?null:bdStamp(checkOut);
 // Recheck locks and the verified event snapshot in the actual write. A
 // concurrent punch or HR decision cannot be overwritten by stale totals.
 const write=await db.prepare("INSERT INTO employee_attendance(staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours,notes) SELECT ?,?,?,?,'present',?,?,?,?,'Combined attendance: see per-source event history' WHERE NOT EXISTS(SELECT 1 FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid')) AND NOT EXISTS(SELECT 1 FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave')) AND (SELECT COUNT(*) FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=?)=? AND (SELECT COALESCE(MAX(id),0) FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=?)=?" +(appliedTolerance?" AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)":"")+" ON CONFLICT(staff_id,date) DO UPDATE SET check_in=excluded.check_in,check_out=excluded.check_out,status='present',gross_hours=excluded.gross_hours,break_minutes=excluded.break_minutes,work_hours=excluded.work_hours,overtime_hours=excluded.overtime_hours")
 .bind(staffId,day,stampedIn,stampedOut,Number(grossHours.toFixed(2)),Number(breakMinutes.toFixed(2)),Number(workHours.toFixed(2)),Number(overtime.toFixed(2)),staffId,day.slice(0,7),staffId,day,staffId,day,valid.length,staffId,day,latest,...(appliedTolerance?[MIXED_ATTENDANCE_SETTING,String(appliedTolerance)]:[])).run();
 if(Number(write.meta?.changes||0)!==1)return {reconciled:false,locked:false,needsReview:true,reason:"Attendance or payroll changed; recalculate from current evidence",eventCount:valid.length};
 return {reconciled:true,locked:false,eventCount:valid.length,grossHours:Number(grossHours.toFixed(2)),breakMinutes:Number(breakMinutes.toFixed(2)),
   workHours:Number(workHours.toFixed(2)),checkIn:stampedIn,checkOut:stampedOut,breakOpen,completedShifts};
}
