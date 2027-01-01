import {Form,Link,useLoaderData,useNavigation} from "react-router";
import type {LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {reportHeaders} from "../lib/btrc-reporting.server";
import {denied,loadAudit} from "../lib/monthly-compliance-audit-load.server";
import {monthlyAuditText} from "../lib/monthly-audit-copy";
import {useUiLanguage} from "../lib/use-ui-language";

export const headers=()=>reportHeaders;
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
