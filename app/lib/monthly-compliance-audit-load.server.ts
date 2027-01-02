import type {LoaderFunctionArgs} from "react-router";
import {data} from "react-router";
import {auditAccess,auditPeriod,buildAudit,type AuditEnv,type AuditRow} from "./monthly-compliance-audit.server";
import {authorizeExport,markCsv} from "./export-guard.server";
import {brandedPdfReport,reportCsvCell,reportHeaders} from "./btrc-reporting.server";
import {tableXlsx} from "./cloud-ip-log-export";

// Shared by the page loader and the export resource route; server-only.
const columnHeaders=["Section","Metric","Period / as of","Value","Unit","Evidence / limitations"];
const cells=(rows:AuditRow[])=>rows.map(r=>[r.section,r.metric,r.period,r.value,r.unit,r.evidence]);
const csv=(rows:unknown[][])=>[columnHeaders,...rows].map(line=>line.map(reportCsvCell).join(",")).join("\r\n");
export const denied=(status:number,message:string)=>new Response(message,{status,headers:reportHeaders});
export async function loadAudit({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuditEnv;
 const {actor,tenant,canExport}=await auditAccess(env,request);
 const url=new URL(request.url),format=url.searchParams.get("format");
 if(format!==null&&!["csv","xlsx","pdf"].includes(format))throw denied(400,"Unknown export format");
 if(format&&!canExport)throw denied(403,"Export permission required");
 const period=auditPeriod(url.searchParams);
 const fingerprint=format?await authorizeExport(env,actor,"monthly-compliance-audit"):"";
 const rows=await buildAudit(env,tenant,period);
 if(!format)return data({rows,period,canExport},{headers:reportHeaders});
 const filename="monthly-compliance-audit-"+period.from+"-to-"+period.to;
 const columns=cells(rows);
 let body:BodyInit,mime:string;
 if(format==="pdf"){
  const pdf=await brandedPdfReport(env,columnHeaders,columns,filename,"Internal monthly compliance and finance audit · "+period.from+" to "+period.to);
  body=await pdf.arrayBuffer();mime="application/pdf";
 }else if(format==="xlsx"){
  body=tableXlsx(columnHeaders,columns,"Monthly audit",[23,47,32,15,12,80]).buffer as ArrayBuffer;
  mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
 }else{
  body="\uFEFF"+markCsv(csv(columns),fingerprint);mime="text/csv; charset=utf-8";
 }
 const audit=await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
  .bind(actor.staffId,"report.export","reports","monthly_compliance_audit",filename,JSON.stringify({format,from:period.from,to:period.to,rows:rows.length})).run();
 if(audit.meta.changes!==1)throw denied(503,"Export audit unavailable");
 return new Response(body,{headers:{...reportHeaders,"X-ERP-Document":fingerprint,"Content-Type":mime,"Content-Disposition":'attachment; filename="'+filename+'.'+format+'"'}});
}

