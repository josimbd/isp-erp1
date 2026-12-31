import {Form,Link,useLoaderData,useNavigation} from "react-router";
import type {LoaderFunctionArgs} from "react-router";
import {data} from "react-router";
import {useState} from "react";
import {auditAccess,auditPeriod,buildAudit,type AuditEnv,type AuditRow} from "../lib/monthly-compliance-audit.server";
import {authorizeExport,markCsv} from "../lib/export-guard.server";
import {brandedPdfReport,reportCsvCell,reportHeaders} from "../lib/btrc-reporting.server";
import {tableXlsx} from "../lib/cloud-ip-log-export";
import {monthlyAuditText} from "../lib/monthly-audit-copy";
import {useUiLanguage} from "../lib/use-ui-language";

export const headers=()=>reportHeaders;
const columnHeaders=["Section","Metric","Period / as of","Value","Unit","Evidence / limitations"];
const cells=(rows:AuditRow[])=>rows.map(r=>[r.section,r.metric,r.period,r.value,r.unit,r.evidence]);
const csv=(rows:unknown[][])=>[columnHeaders,...rows].map(line=>line.map(reportCsvCell).join(",")).join("\r\n");
const denied=(status:number,message:string)=>new Response(message,{status,headers:reportHeaders});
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

export async function loader(args:LoaderFunctionArgs){
 if(new URL(args.request.url).searchParams.has("format"))throw denied(400,"Use the export resource");
 return loadAudit(args);
}

const panel:React.CSSProperties={minWidth:0,border:"1px solid var(--surface-border)",background:"var(--bg-surface)",borderRadius:12,padding:14,display:"grid",gap:10};
const field:React.CSSProperties={display:"grid",gap:6,minWidth:0};
const control:React.CSSProperties={height:40,maxWidth:"100%",boxSizing:"border-box",border:"1px solid var(--surface-border)",background:"var(--bg-surface)",color:"var(--color-text-main)",borderRadius:7,padding:"0 9px"};
const button:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",color:"var(--color-on-primary,white)",background:"var(--color-primary)",border:0,borderRadius:8,padding:"10px 14px",fontWeight:650,textDecoration:"none"};
export default function MonthlyComplianceAudit(){
 const {t:translate,language}=useUiLanguage(),{period,rows,canExport}=useLoaderData<typeof loader>();
 const t=(value:string)=>monthlyAuditText(value,language,translate);
 const [mode,setMode]=useState(period.mode);const nav=useNavigation();
 const downloadable=(format:string)=>"/modules/reports/monthly-audit/export?"+new URLSearchParams({period:period.mode,month:period.month,from:period.from,to:period.to,format});
 const sections=[...new Set(rows.map(r=>r.section))];
 return <main style={{maxWidth:1200,margin:"0 auto",display:"grid",gap:14,padding:"16px",color:"var(--color-text-main)",minWidth:0}}>
  <header style={{display:"flex",flexWrap:"wrap",alignItems:"start",justifyContent:"space-between",gap:12}}><div><Link to="/modules/reports">{t("Reports & Analytics")}</Link><h1>{t("Monthly Compliance & Finance Audit")}</h1><p>{t("Internal evidence summary")} · {period.from} – {period.to}</p></div>
  {canExport&&<div style={{display:"flex",flexWrap:"wrap",gap:8}}>{["csv","xlsx","pdf"].map(f=><a key={f} href={downloadable(f)} style={button}>{t(f==="xlsx"?"Download Excel":f==="csv"?"Download CSV":"Download PDF")}</a>)}</div>}</header>
  <section style={panel}><Form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(180px,100%),1fr))",gap:10,alignItems:"end"}}>
   <label style={field}>{t("Period")}<select value={mode} onChange={e=>setMode(e.target.value as typeof mode)} name="period" style={control}><option value="monthly">{t("Monthly")}</option><option value="custom">{t("Date range")}</option></select></label>
   {mode==="monthly"?<label style={field}>{t("Month")}<input name="month" type="month" defaultValue={period.month} max={period.today.slice(0,7)} required style={control}/></label>:<>
    <label style={field}>{t("From Date")}<input name="from" type="date" defaultValue={period.from} max={period.today} required style={control}/></label>
    <label style={field}>{t("To Date")}<input name="to" type="date" defaultValue={period.to} max={period.today} required style={control}/></label></>}
   <button disabled={nav.state!=="idle"} style={button}>{t(nav.state==="idle"?"View Report":"Loading.")}</button>
  </Form><small>{t("Unavailable is not zero. Historical active roster and closing due are not reconstructed. Official BTRC reports remain separate.")}</small></section>
  {sections.map(section=><section key={section} style={panel}><h2 style={{margin:0,fontSize:18}}>{t(section)}</h2><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(240px,100%),1fr))",gap:9}}>
   {rows.filter(r=>r.section===section).map((r,i)=><article key={i} style={{...panel,padding:11,boxShadow:"none"}}><b>{t(r.metric)}</b><strong style={{fontSize:22}}>{r.value===null?t("Unavailable"):r.unit==="BDT"?("৳ "+r.value.toLocaleString("en-BD",{minimumFractionDigits:2})):r.value.toLocaleString("en-BD")+" "+t(r.unit)}</strong><small>{r.period}</small><small>{t(r.evidence)}</small></article>)}
  </div></section>)}
 </main>;
}
