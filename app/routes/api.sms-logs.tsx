import {smsProjectionTable} from "../lib/sms-log.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

/** Only fixed server-owned query fragments are accepted by the caller.
 * D1 limits each compound SELECT to five terms; nest additional sources.
 * Never drop an audit source just to reduce the count. */
export function boundedSmsReportUnion(parts:readonly string[]):string {
 if(parts.length<=5)return parts.join(" UNION ALL ");
 return [...parts.slice(0,4),"SELECT * FROM ("+boundedSmsReportUnion(parts.slice(4))+")"].join(" UNION ALL ");
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const headers={"Cache-Control":"no-store"};
  try{
  const actor=await getStaffSession(env,request);
  if(!actor)return Response.json({success:false,error:"Authentication required."},{status:401,headers});
  if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage")||!await tenantSettingsAdmin(env,actor))
    return Response.json({success:false,error:"SMS administration permission required."},{status:403,headers});
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)return Response.json({success:false,error:"Isolated installation required."},{status:403,headers});
  const params=new URL(request.url).searchParams;
  const raw=params.get("limit")??"50";
  const limit=/^[1-9]\d{0,2}$/.test(raw)?Math.min(100,Number(raw)):50;
  const status=(params.get("status")||"").slice(0,32),source=(params.get("source")||"").slice(0,32),query=(params.get("q")||"").trim().slice(0,80);
  const from=params.get("from")||"",to=params.get("to")||"";
  if([from,to].some(d=>d&&!/^\d{4}-\d{2}-\d{2}$/.test(d)))return Response.json({success:false,error:"Invalid date filter."},{status:400,headers});
  // The report includes all existing audit trails. Only the underlying legacy
  // gateway outcomes and newly identified vault outcomes count as submissions.
  // Invoice queue/history rows mirror the legacy dispatch and must not inflate KPI.
  // D1 permits at most five SELECT terms; keep seven sources in bounded
  // nested groups in both complete and degraded report plans.
  const rawUnion=`SELECT 'legacy' AS source,id,CASE WHEN message LIKE 'SMS submitted:%' THEN 'submitted' ELSE 'failed' END AS status,created_at,NULL AS provider,CASE WHEN substr(message,-7) GLOB '[*][*][*][0-9][0-9][0-9][0-9]' THEN substr(message,-7) ELSE NULL END AS recipient,1 AS counted,NULL AS delivery_status,0 AS can_refresh,NULL AS provider_http_status,NULL AS response_shape FROM system_logs WHERE category='system' AND (message LIKE 'SMS submitted:%' OR message LIKE 'SMS failed:%')
    UNION ALL SELECT 'manual',id,CASE WHEN json_valid(message) THEN json_extract(message,'$.status') ELSE 'unknown' END,created_at,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider'),CASE WHEN json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.phone') GLOB '[*][*][*][0-9][0-9][0-9][0-9]' AND length(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.phone'))=7 THEN json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.phone') ELSE NULL END,CASE WHEN json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.transport') IN ('vault','validation') THEN 1 ELSE 0 END,CASE WHEN json_valid(message) THEN json_extract(message,'$.delivery_status') ELSE NULL END,CASE WHEN json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider')='khudebarta_v2' AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.status')='accepted' AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider_message_id') IS NOT NULL AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider_profile_id') IS NOT NULL THEN 1 ELSE 0 END,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider_http_status'),json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider_response_shape') FROM system_logs WHERE category='sms'
    UNION ALL SELECT 'invoice',id,status,created_at,NULL,NULL,CASE WHEN status='failed' AND detail IN ('Customer phone missing','Invalid SMS recipient or message') THEN 1 ELSE 0 END,NULL,0,NULL,NULL FROM invoice_notifications WHERE channel='sms'
    UNION ALL SELECT 'invoice_queue',id,status,created_at,NULL,NULL,0,NULL,0,NULL,NULL FROM invoice_notification_queue WHERE channel='sms'
    UNION ALL SELECT 'outbox',id,status,COALESCE(sent_at,created_at),NULL,NULL,CASE WHEN support_stage IS NOT NULL AND support_tenant='owner_standalone' THEN 1 ELSE 0 END,NULL,0,NULL,NULL FROM notification_outbox WHERE channel='sms' AND (support_tenant IS NULL OR support_tenant='owner_standalone')
    UNION ALL SELECT 'connection_check',id,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.status'),created_at,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider'),NULL,0,NULL,0,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.http_status'),json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.response_shape') FROM system_logs WHERE category='sms-probe'
    UNION ALL SELECT 'automatic_api',id,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.status'),created_at,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider'),NULL,0,NULL,0,json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider_http_status'),json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.provider_response_shape') FROM system_logs WHERE category='sms-auto-diagnostic' AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.tenant')='owner_standalone'`;
  const parts=rawUnion.split("\n    UNION ALL "),union=boundedSmsReportUnion(parts);
  // Prefer normalized metadata for rows that still have an authoritative
  // original audit row. One indexed composite key prevents duplication; the
  // authoritative status, DLR, counting and retry identity remain unchanged.
  const projectionTable=await smsProjectionTable(env.DB);
  const normalized=(legacy:string)=>`SELECT l.source,l.id,l.status,l.created_at,
    coalesce(n.provider,l.provider) AS provider,coalesce(n.recipient,l.recipient) AS recipient,
    l.counted,l.delivery_status,l.can_refresh,coalesce(n.provider_http_status,l.provider_http_status) AS provider_http_status,
    coalesce(n.response_shape,l.response_shape) AS response_shape FROM (${legacy}) l LEFT JOIN ${projectionTable} n
      ON n.tenant_id='owner_standalone' AND n.source=l.source AND n.source_system_log_id=l.id`;
  const readReport=async(queryUnion:string)=>{
  const {results}=await env.DB.prepare(`SELECT source,id,status,created_at,provider,recipient,delivery_status,can_refresh,provider_http_status,response_shape FROM (${queryUnion})
    WHERE (?='' OR status=?) AND (?='' OR source=?) AND (?='' OR instr(lower(coalesce(provider,'')||' '||coalesce(recipient,'')||' '||source||' '||coalesce(status,'')||' '||id),lower(?))>0)
    AND (?='' OR datetime(created_at,'+6 hours')>=datetime(?)) AND (?='' OR datetime(created_at,'+6 hours')<datetime(?,'+1 day'))
    ORDER BY created_at DESC,id DESC LIMIT ?`).bind(status,status,source,source,query,query,from,from,to,to,limit).all();
  const kpi=await env.DB.prepare(`SELECT
    COALESCE(SUM(CASE WHEN counted=1 AND status IN ('accepted','submitted','sent','delivered') AND datetime(created_at)>=datetime('now','+6 hours','start of day','-6 hours') THEN 1 ELSE 0 END),0) AS today,
    COALESCE(SUM(CASE WHEN counted=1 AND status IN ('accepted','submitted','sent','delivered') THEN 1 ELSE 0 END),0) AS monthly,
    COALESCE(SUM(CASE WHEN counted=1 AND (status IN ('failed','invalid','rejected') OR delivery_status='failed') THEN 1 ELSE 0 END),0) AS failed
    FROM (${queryUnion}) WHERE datetime(created_at)>=datetime('now','+6 hours','start of month','-6 hours')`).first<{today:number;monthly:number;failed:number}>();
    return {results,kpi};
  };
  const gaps:string[]=[];
  let report:Awaited<ReturnType<typeof readReport>>;
  if(!projectionTable)gaps.push("sms_logs");
  try{report=await readReport(projectionTable?normalized(union):union);}
  catch{
    // A rolling upgrade or older D1 may be missing a table/legacy column.
    // Probe known fixed SQL fragments independently. Never expose SQL errors.
    const names=["legacy","manual","invoice","invoice_queue","outbox","connection_check","automatic_api"];
    const available:string[]=[];
    for(let i=0;i<parts.length;i++){
      try{await env.DB.prepare(`SELECT id FROM (${parts[i]}) LIMIT 0`).all();available.push("SELECT * FROM (WITH sms_source(source,id,status,created_at,provider,recipient,counted,delivery_status,can_refresh,provider_http_status,response_shape) AS ("+parts[i]+") SELECT * FROM sms_source)");}
      catch{gaps.push(names[i]);}
    }
    const projection="SELECT source,source_system_log_id AS id,status,created_at,provider,recipient,counted,NULL AS delivery_status,0 AS can_refresh,provider_http_status,response_shape FROM "+projectionTable+" WHERE tenant_id='owner_standalone'";
    let projected=false;
    if(projectionTable){try{await env.DB.prepare(`SELECT id FROM (${projection}) LIMIT 0`).all();projected=true;}
    catch{gaps.push("sms_logs");}}
    const legacy=boundedSmsReportUnion(available);
    const combined=projected&&legacy?normalized(legacy):legacy;
    const recoverable=["manual","automatic_api"].filter(name=>gaps.includes(name));
    const recovery=projected&&recoverable.length?projection+" AND source IN ("+recoverable.map(name=>"'"+name+"'").join(",")+")":"";
    const partial=boundedSmsReportUnion([combined,recovery].filter(Boolean));
    if(!partial)return Response.json({success:false,error:"Delivery logs unavailable",coverage:{complete:false,unavailable_sources:gaps}},{status:503,headers});
    report=await readReport(partial);
  }
  const {results,kpi}=report;
  const manualIds=[...new Set((results as Array<Record<string,unknown>>).filter(row=>["manual","automatic_api"].includes(String(row.source))&&typeof row.id==="number").map(row=>Number(row.id)))];
  const diagnostics=new Map<number,Record<string,unknown>>();
  if(manualIds.length)try{
    const {results:details}=await env.DB.prepare("SELECT id,category,message,staff_id,created_at FROM system_logs WHERE category IN ('sms','sms-auto-diagnostic') AND id IN ("+manualIds.map(()=>"?").join(",")+")").bind(...manualIds).all<{id:number;category:string;message:string;staff_id:number;created_at:string}>();
    // The report limit is at most 100, matching D1's bind limit. Fetch all
    // retry claims in one set instead of spending one Free-plan query per row.
    // Failure leaves Retry unavailable, without hiding existing diagnostics.
    let retryHistoryReady=false;
    const retried=new Set<number>();
    try{
      const retryOf="json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.retry_of')";
      const {results:claims}=await env.DB.prepare("SELECT DISTINCT "+retryOf+" AS retry_of FROM system_logs WHERE category='sms' AND "+retryOf+" IN ("+manualIds.map(()=>"?").join(",")+")").bind(...manualIds).all<{retry_of:number}>();
      for(const claim of claims)retried.add(claim.retry_of);
      retryHistoryReady=true;
    }catch{gaps.push("retry_history");}
    for(const {id,category,message,staff_id,created_at} of details){
      try{const row=JSON.parse(message);if(category==="sms-auto-diagnostic"&&row.tenant!=="owner_standalone")continue;const recent=Date.now()-Date.parse(created_at.replace(" ","T")+"Z")<86400000;
        const entry:Record<string,unknown>={can_retry:category==="sms"&&retryHistoryReady&&staff_id===actor.staffId&&recent&&row.status==="rejected"&&row.definite_rejection===true&&Boolean(row.retry_envelope)&&!retried.has(id)};
        if(category==="sms-auto-diagnostic"&&Number.isSafeInteger(row.payment_id)&&row.payment_id>0)entry.payment_id=row.payment_id;
        for(const key of ["request_preview","response_preview","failure_reason"])if(typeof row[key]==="string")entry[key]=row[key].slice(0,4096);
        diagnostics.set(id,entry);
      }catch{/* malformed log unavailable */}
    }
  }catch{gaps.push("diagnostics");}
  const data=(results as Array<Record<string,unknown>>).map(row=>({...row,...(["manual","automatic_api"].includes(String(row.source))?diagnostics.get(Number(row.id)):undefined)}));
  let balanceRows:Array<{key:string;value:string;updated_at:string}>=[];
  try{({results:balanceRows}=await env.DB.prepare("SELECT key,value,updated_at FROM settings WHERE key LIKE 'sms_balance:owner_standalone:%'").all<{key:string;value:string;updated_at:string}>());}catch{gaps.push("balances");}
  const balances:Record<string,{amount:number;unit:string;updatedAt:string;source:string}>={};
  for(const row of balanceRows){
    const provider=row.key.slice("sms_balance:owner_standalone:".length);
    if(!/^[a-z][a-z0-9_-]{0,63}$/.test(provider)||provider==="constructor")continue;
    try{const value=JSON.parse(row.value);if(typeof value.amount==="number"&&Number.isFinite(value.amount)&&value.amount>=0&&["sms","BDT"].includes(value.unit))balances[provider]={amount:value.amount,unit:value.unit,updatedAt:row.updated_at,source:value.source==='live'?'live':'manual'};}catch{/* Invalid manual balance is unavailable. */}
  }
  // KPI unavailable rather than misleading zero/partial totals when an
  // underlying historical counting source is missing.
  const completeCounters=!gaps.some(name=>["legacy","manual","invoice","outbox"].includes(name));
  return Response.json({success:true,data,kpi:completeCounters?kpi:null,balances,coverage:{complete:gaps.length===0,unavailable_sources:gaps}},{headers});
  }catch{return Response.json({success:false,error:"Delivery logs unavailable",coverage:{complete:false,unavailable_sources:["report"]}},{status:503,headers});}
}
