import {checkNetworkGuard} from "../lib/staff-network-guard.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { reconcileAttendanceDay } from "../lib/hrm-attendance-reconcile.server";
import {multiShiftEnabled,shiftKey} from "../lib/hrm-multi-shift.server";
import {allowedPunches,bdWorkDate,type HrmPunchName} from "../lib/hrm-punch-state";
import {resolveSharedKiosk,kioskMembershipGuard,kioskGuardBindings,type KioskContext} from "../lib/hrm-shared-kiosk.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
const admin=(s:any)=>s.role==="admin"||s.role==="super_admin";
const haversineMeters=(aLat:number,aLon:number,bLat:number,bLon:number)=>{
 const rad=Math.PI/180,latDelta=(bLat-aLat)*rad,lonDelta=(bLon-aLon)*rad;
 const v=Math.sin(latDelta/2)**2+Math.cos(aLat*rad)*Math.cos(bLat*rad)*Math.sin(lonDelta/2)**2;
 return 6371000*2*Math.asin(Math.min(1,Math.sqrt(v)));
};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Staff Attendance permission not granted. Ask Admin to allow hrm.attendance.self for your assigned role.",required_permission:"hrm.attendance.self"},{status:403});
 let kiosk:KioskContext|null;
 try{kiosk=await resolveSharedKiosk(env,request,session.staffId);}catch{return Response.json({success:false,error:"This browser kiosk is not authorized for your employee account. Ask Admin."},{status:403,headers:{"Cache-Control":"no-store"}});}
 const url=new URL(request.url);const month=url.searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return Response.json({success:false,error:"Invalid month"},{status:400});
 const {results}=await env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC LIMIT 40").bind(session.staffId,month).all();
 const punches=await env.DB.prepare("SELECT id,occurred_at,punch_type,source,processing_status FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,7)=? ORDER BY occurred_at DESC,id DESC LIMIT 160").bind(session.staffId,month).all();
 const multiShift=Boolean(kiosk)||await multiShiftEnabled(env);
 const today=bdWorkDate(Date.now());
 const daily=multiShift?(await env.DB.prepare("SELECT occurred_at,punch_type,processing_status FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,10)=? AND processing_status IN ('processed','pending') ORDER BY occurred_at,id LIMIT 301").bind(session.staffId,today).all<{occurred_at:string;punch_type:string;processing_status:string}>()).results:[];
 const row=(results||[]).find(r=>r.date===today) as {check_in:string|null;check_out:string|null}|undefined;
 const allowedToday=multiShift&&daily.length<=300?allowedPunches(row,daily,true):multiShift?{check_in:false,check_out:false,break_start:false,break_end:false}:undefined;
 return Response.json({success:true,attendance:results||[],punches:punches.results||[],sharedKiosk:Boolean(kiosk),multiShift,allowedToday},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Staff Attendance permission not granted. Ask Admin to allow hrm.attendance.self for your assigned role.",required_permission:"hrm.attendance.self"},{status:403});
 let kiosk:KioskContext|null;
 try{kiosk=await resolveSharedKiosk(env,request,session.staffId);}catch{return Response.json({success:false,error:"This browser kiosk is not authorized for your employee account. Ask Admin."},{status:403,headers:{"Cache-Control":"no-store"}});}
 const networkBlock=await checkNetworkGuard(env,request,session.staffId,session.role,"attendance");
 if(networkBlock)return networkBlock;
 const envWithFiles=env as AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket};
 if(!envWithFiles.CUSTOMER_DOCUMENTS)return Response.json({success:false,error:"Private attendance selfie storage is unavailable. Contact HR."},{status:503});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().startsWith("multipart/form-data"))return Response.json({success:false,error:"A fresh camera selfie is required with each Mobile GPS punch."},{status:415});
 const length=Number(request.headers.get("Content-Length")||0);
 if(length>1024*1024)return Response.json({success:false,error:"Selfie request exceeds 1 MB"},{status:413});
 let body:FormData;try{body=await request.formData();}catch{return Response.json({success:false,error:"Invalid attendance form"},{status:400});}
 const get=(name:string)=>body.get(name);
 const selfie=get("selfie");
 if(!(selfie instanceof File)||selfie.type!=="image/jpeg"||selfie.size<1000||selfie.size>650000)return Response.json({success:false,error:"Take a fresh JPEG selfie between 1 KB and 650 KB."},{status:400});
 const photoBytes=new Uint8Array(await selfie.arrayBuffer());
 if(photoBytes[0]!==0xff||photoBytes[1]!==0xd8||photoBytes[2]!==0xff||photoBytes[photoBytes.length-2]!==0xff||photoBytes[photoBytes.length-1]!==0xd9)return Response.json({success:false,error:"Selfie file is not a valid JPEG image"},{status:400});
 const capturedAt=Number(get("selfie_captured_at"));
 if(!Number.isFinite(capturedAt)||Date.now()-capturedAt>120000||capturedAt>Date.now()+30000)return Response.json({success:false,error:"Please take a new selfie within two minutes of attendance."},{status:400});
 const punch=String(get("punch_type")||"");if(!["check_in","check_out","break_start","break_end"].includes(punch))return Response.json({success:false,error:"Choose Check-in, Lunch Out, Lunch In or Check-out."},{status:400});
 const lat=Number(get("latitude")),lon=Number(get("longitude")),accuracy=Number(get("accuracy"));
 if(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lon)||lon < -180||lon>180||!Number.isFinite(accuracy)||accuracy<=0||accuracy>10000)return Response.json({success:false,error:"A fresh GPS reading is required; readings too weak to locate your phone cannot be saved."},{status:400});
 const fixTime=Number(get("position_timestamp"));
 const ageMs=Date.now()-fixTime;
 if(!Number.isFinite(fixTime)||!Number.isFinite(ageMs)||ageMs < -30000||ageMs > 120000)
  return Response.json({success:false,error:"A fresh GPS fix from the past two minutes is required. Enable location and retry."},{status:400});
 const sites=await env.DB.prepare("SELECT id,name,latitude,longitude,radius_m FROM hrm_attendance_locations l WHERE is_active=1 AND (?=1 OR l.branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=l.branch_id)) ORDER BY radius_m ASC,id LIMIT 300").bind(admin(session)?1:0,session.staffId).all<{id:number;name:string;latitude:number;longitude:number;radius_m:number}>();
 const siteChecks=(sites.results||[]).map(site=>({...site,distance:haversineMeters(lat,lon,Number(site.latitude),Number(site.longitude))}));
 const verifiedSite=siteChecks.find(site=>accuracy<=Math.min(150,site.radius_m)&&site.distance+accuracy<=Number(site.radius_m));
 const approximateSite=verifiedSite?null:siteChecks
  .filter(site=>site.distance<=Number(site.radius_m)+Math.min(accuracy,250))
  .sort((a,b)=>a.distance-b.distance)[0];
 const matched=verifiedSite||approximateSite||null;
 const reviewSite=matched||siteChecks.slice().sort((a,b)=>a.distance-b.distance)[0]||null;
 const locationVerification=verifiedSite?"verified":matched?"approximate":"unverified";
 const locationNeedsReview=!verifiedSite;
 const locationReviewReason=!siteChecks.length?"no_approved_site":!matched?"outside_approved_site":!verifiedSite?"approximate_gps":null;
 const now=new Date();const localBangladesh=new Date(now.getTime()+6*60*60*1000).toISOString();const date=localBangladesh.slice(0,10);const stamp=localBangladesh.replace("Z","+06:00");const ip=request.headers.get("CF-Connecting-IP")||"unknown";const ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const prior=await env.DB.prepare("SELECT check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1").bind(session.staffId,date).first<{check_in:string|null;check_out:string|null}>();
 let kioskSnapshot:{n:number;max_id:number}|null=null;
 if(kiosk||await multiShiftEnabled(env)){
  const daily=await env.DB.prepare("SELECT id,occurred_at,punch_type,processing_status FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,10)=? AND processing_status IN ('processed','pending') ORDER BY occurred_at,id LIMIT 301").bind(session.staffId,date).all<{id:number;occurred_at:string;punch_type:string;processing_status:string}>();
  const evidence=daily.results||[];
  if(evidence.length>300||!allowedPunches(prior,evidence,true)[punch as HrmPunchName])return Response.json({success:false,error:"Punch unavailable for the current shift or awaiting HR review."},{status:409});
  kioskSnapshot={n:evidence.length,max_id:evidence.reduce((max,e)=>Math.max(max,e.id),0)};
 }else{
 if(punch==="check_in"&&prior?.check_in)return Response.json({success:false,error:"আজ Check In আগেই রেকর্ড হয়েছে। আবার Check In করা যাবে না।"},{status:409});
 if(punch==="check_out"&&!prior?.check_in)return Response.json({success:false,error:"Check-out-এর আগে যেকোনো অনুমোদিত উৎস থেকে Check-in করতে হবে।"},{status:409});
 if(["break_start","break_end","check_out"].includes(String(punch))){
  if(!prior?.check_in)return Response.json({success:false,error:"Lunch ও Check-out-এর আগে Check-in থাকতে হবে।"},{status:409});
  const daily=await env.DB.prepare("SELECT punch_type FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=? ORDER BY occurred_at,id").bind(session.staffId,date).all<{punch_type:string}>();
  let breakOpen=false;
  for(const item of daily.results||[]){
   if(item.punch_type==="break_start")breakOpen=true;
   if(item.punch_type==="break_end")breakOpen=false;
  }
  const done=await env.DB.prepare("SELECT check_out FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1").bind(session.staffId,date).first<{check_out:string|null}>();
  if(punch==="break_start"&&(breakOpen||done?.check_out))return Response.json({success:false,error:breakOpen?"Lunch Out দেওয়া আছে—Lunch In দিন।":"Check-out-এর পরে Lunch Out দেওয়া যাবে না।"},{status:409});
  if(punch==="break_end"&&(!breakOpen||done?.check_out))return Response.json({success:false,error:"Lunch In দেওয়ার জন্য একটি খোলা Lunch Out থাকতে হবে।"},{status:409});
  if(punch==="check_out"&&breakOpen)return Response.json({success:false,error:"Lunch চলছে, আগে Lunch In দিন।"},{status:409});
  if(punch==="check_out"&&done?.check_out)return Response.json({success:false,error:"আজ Check-out আগেই সম্পন্ন হয়েছে।"},{status:409});
 }
 }
 const locked=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(session.staffId,date.slice(0,7)).first();
 const manualConflict=await env.DB.prepare("SELECT id FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave') LIMIT 1").bind(session.staffId,date).first();
 if(kiosk&&(locked||manualConflict||locationNeedsReview))return Response.json({success:false,error:"Shared kiosk requires verified location and an unlocked attendance day. Contact HR."},{status:409});
 const status=locked||manualConflict||locationNeedsReview?"pending":"processed";
 const metadata=JSON.stringify({attendance_location_id:reviewSite?.id??null,attendance_location:reviewSite?.name??null,location_verification:locationVerification,gps_accuracy_m:accuracy,site_distance_m:reviewSite?Number(reviewSite.distance.toFixed(1)):null,site_radius_m:reviewSite?Number(reviewSite.radius_m):null,gps_fix_age_ms:ageMs,gps_review_reason:locationReviewReason,origin:kiosk?"shared_browser_kiosk":"browser_geolocation",kiosk_device_id:kiosk?.deviceId??null,client_user_agent:ua,selfie_required:true});
 const digestBytes=new Uint8Array(await crypto.subtle.digest("SHA-256",photoBytes));
 const sha256=Array.from(digestBytes,b=>b.toString(16).padStart(2,"0")).join("");
 const suffix=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
 const selfieKey="hrm/selfies/"+session.staffId+"/"+date.slice(0,7)+"/"+suffix+".jpg";
 try{await envWithFiles.CUSTOMER_DOCUMENTS.put(selfieKey,photoBytes,{httpMetadata:{contentType:"image/jpeg"},customMetadata:{source:"Mobile GPS",staff:String(session.staffId),sha256}});}
 catch{return Response.json({success:false,error:"Could not save private selfie evidence. Attendance was not recorded."},{status:503});}
 let inserted;
 try{
  if(kioskSnapshot){
   // Recheck current membership, same-day evidence and payroll fences inside
   // the INSERT. Concurrent clicks or revocation during selfie upload fail closed.
   const gate=kiosk?kioskMembershipGuard:"EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1')";
   const gateArgs=kiosk?kioskGuardBindings(kiosk,session.staffId):[shiftKey(env)];
   const seq="staff_id=? AND substr(occurred_at,1,10)=? AND processing_status IN ('processed','pending')";
   inserted=await env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,staff_id,occurred_at,punch_type,source,latitude,longitude,location_accuracy,raw_payload_json,processing_status,selfie_r2_key,selfie_sha256,selfie_captured_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE "+gate+" AND (SELECT count(*) FROM hrm_attendance_events WHERE "+seq+")=? AND (SELECT coalesce(max(id),0) FROM hrm_attendance_events WHERE "+seq+")=? AND NOT EXISTS(SELECT 1 FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid')) AND NOT EXISTS(SELECT 1 FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave'))")
    .bind(kiosk?.deviceId??null,session.staffId,stamp,punch,"Mobile GPS",lat,lon,accuracy,metadata,status,selfieKey,sha256,new Date(capturedAt).toISOString(),...gateArgs,session.staffId,date,kioskSnapshot.n,session.staffId,date,kioskSnapshot.max_id,session.staffId,date.slice(0,7),session.staffId,date).run();
  }else
  inserted=await env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,staff_id,occurred_at,punch_type,source,latitude,longitude,location_accuracy,raw_payload_json,processing_status,selfie_r2_key,selfie_sha256,selfie_captured_at) SELECT NULL,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM hrm_attendance_events WHERE staff_id=? AND source='Mobile GPS' AND punch_type=? AND substr(occurred_at,1,10)=?)")
   .bind(session.staffId,stamp,punch,"Mobile GPS",lat,lon,accuracy,metadata,status,selfieKey,sha256,new Date(capturedAt).toISOString(),session.staffId,punch,date).run();
 }catch{
  await envWithFiles.CUSTOMER_DOCUMENTS.delete(selfieKey).catch(()=>{});
  return Response.json({success:false,error:"Attendance could not be saved; the selfie upload was rolled back."},{status:500});
 }
 if(Number(inserted.meta?.changes||0)!==1){
  await envWithFiles.CUSTOMER_DOCUMENTS.delete(selfieKey).catch(()=>{});
  return Response.json({success:false,error:"আজকের Mobile GPS "+punch+" আগেই রেকর্ড হয়েছে। Device-এর Punch আলাদা History-তে থাকবে।"},{status:409});
 }
 const result=status==="processed"
  ?await reconcileAttendanceDay(env.DB,session.staffId,date).catch(()=>({reconciled:false,needsReview:true,reason:"Attendance summary could not be updated"}))
  :{reconciled:false,needsReview:true};
 const requiresReview=!result.reconciled;
 const reviewReason="reason" in result?result.reason:undefined;
 let recordedStatus=status,reviewQueued=status==="pending";
 // A definitive reconciliation rejection goes into the existing HR queue.
 // Fence on our exact event and the failed snapshot; do not undo a concurrent
 // change or demote evidence when the summary write outcome is unknown.
 if(status==="processed"&&requiresReview&&"latestEventId" in result&&typeof result.latestEventId==="number"&&"eventCount" in result&&typeof result.eventCount==="number"){
  const seq="staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=?";
  const marked=await env.DB.prepare("UPDATE hrm_attendance_events SET processing_status='pending',raw_payload_json=? WHERE staff_id=? AND occurred_at=? AND selfie_r2_key=? AND processing_status='processed' AND (SELECT COUNT(*) FROM hrm_attendance_events WHERE "+seq+")=? AND (SELECT COALESCE(MAX(id),0) FROM hrm_attendance_events WHERE "+seq+")=?")
   .bind(JSON.stringify({...JSON.parse(metadata),reconciliation_review_reason:reviewReason}),session.staffId,stamp,selfieKey,session.staffId,date,result.eventCount,session.staffId,date,result.latestEventId).run().catch(()=>null);
  if(Number(marked?.meta?.changes||0)===1){recordedStatus="pending";reviewQueued=true;}
 }
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,punch,"hrm","employee_attendance",String(session.staffId)+":"+date,JSON.stringify({punch_type:punch,at:stamp,latitude:lat,longitude:lon,accuracy,attendance_location_id:reviewSite?.id??null,attendance_location:reviewSite?.name??null,location_verification:locationVerification,gps_review_reason:locationReviewReason,site_distance_m:reviewSite?Number(reviewSite.distance.toFixed(1)):null,site_radius_m:reviewSite?Number(reviewSite.radius_m):null,gps_age_ms:ageMs,ip,user_agent:ua,source:"Mobile GPS",kiosk_device_id:kiosk?.deviceId??null,status:recordedStatus,reconciled:result.reconciled,requires_review:requiresReview,review_queued:reviewQueued,reconciliation_review_reason:reviewReason,selfie_sha256:sha256,selfie_stored:true})).run();
 return Response.json({success:true,message:requiresReview?(reviewQueued?"GPS Punch saved for HR review; finalized payroll and prior attendance were unchanged.":"GPS punch recorded but the daily summary could not be confirmed. Contact HR before trying again."):punch==="check_in"?"GPS Check-in saved.":punch==="check_out"?"GPS Check-out saved.":punch==="break_start"?"Lunch Out saved.":"Lunch In saved. Break time recorded.",at:stamp,location:reviewSite?.name||"Location needs review",location_verification:locationVerification,gps_accuracy_m:accuracy,site_distance_m:reviewSite?Number(reviewSite.distance.toFixed(1)):null,site_radius_m:reviewSite?Number(reviewSite.radius_m):null,source:"Mobile GPS",reconciled:result.reconciled,selfie_saved:true,requires_review:requiresReview,review_queued:reviewQueued},{status:requiresReview?202:200,headers:{"Cache-Control":"no-store"}});
}
