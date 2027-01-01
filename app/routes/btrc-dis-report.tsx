import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useLoaderData } from "react-router";
import {disVatView} from "../lib/btrc-upstream-vat";
import {useUiLanguage} from "../lib/use-ui-language";
import { generateMonthlyBtrcDisReport } from "../../workers/lib/btrc-dis-monthly";
import {csvReport,brandedPdfReport,requireTenantReportAccess,reportHeaders} from "../lib/btrc-reporting.server";
import {readReportPeriod,periodContainsMonth,periodQuery,reportName} from "../lib/btrc-report-period";
import { getAdminSession, getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

const HEADERS = ["Sl","Month","Year","Client's Username","Client Type","Client Mobile No.","Client Address","Bandwidth Allocation (Mbps)","Allocated IP","Activation Date","Selling Price BDT (Excluding VAT)"] as const;
const grossHeader="Selling Price BDT (Including VAT)";
type Row = Record<string, string | number>;
function validMonth(value: string) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(value); }
function previousCompleteBdMonth(now = new Date()) {
  const bd = new Date(now.getTime() + 6 * 60 * 60 * 1000);
  const prev = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth() - 1, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
}
export async function action({ request, context }: ActionFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv & CollectorTelemetryEnv;
  const session = await getAdminSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!isSameOrigin(request)) throw new Response("Invalid request origin", { status: 403 });
  if (!hasPermission(session, "btrc.dis.view") || !hasPermission(session, "btrc.dis.export")) {
    throw new Response("Forbidden", { status: 403 });
  }
  await requireTenantReportAccess(env,session);
  const form = await request.formData();
  const month = String(form.get("month") || "");
  if (!validMonth(month) || month !== previousCompleteBdMonth()) {
    throw new Response("Only the previous completed Bangladesh month can be generated manually.", { status: 400 });
  }
  let result;
  try { result = await generateMonthlyBtrcDisReport(env.DB, month, env); }
  catch { throw new Response("Monthly report storage unavailable.", {status:503,headers:{"Cache-Control":"no-store"}}); }
  return redirect("/reports/btrc-dis?test=" + encodeURIComponent(result.created ? "created" : result.reason || "unchanged") + (result.created || result.reason === "already_exists" ? "&month=" + encodeURIComponent(month) : ""));
}
function evidenceNumber(value:unknown):number|string {
  if(value===null||value===undefined||value==="")return "";
  const num=Number(value);return Number.isFinite(num)?num:"";
}
function snapshotRows(value: string, month: string, includingVat=false): Row[] {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid snapshot format");
  const data = parsed as { rows?: unknown };
  if (!Array.isArray(data.rows) || !data.rows.every(row => row && typeof row === "object" && !Array.isArray(row))) throw new Error("Invalid snapshot rows");
  const [year, monthNumber] = month.split("-");
  const monthName = ["January","February","March","April","May","June","July","August","September","October","November","December"][Number(monthNumber)-1] || monthNumber;
  return (data.rows as Record<string, unknown>[]).map((r, index) => ({
    "Sl": index + 1,
    "Month": monthName,
    "Year": year,
    "Client's Username": String(r.client_username || ""),
    "Client Type": String(r.client_type || ""),
    "Client Mobile No.": String(r.client_mobile || ""),
    "Client Address": String(r.client_address || ""),
    "Bandwidth Allocation (Mbps)": evidenceNumber(r.bandwidth_allocation_mbps),
    "Allocated IP": String(r.allocated_ip || ""),
    "Activation Date": (() => { const value=String(r.activation_date || "").slice(0,10); const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value); return match ? `${match[3]}-${match[2]}-${match[1]}` : value; })(),
    [includingVat?grossHeader:HEADERS[10]]: includingVat
      ?(r.price_snapshot_source==="certified_invoice_vat_v1"&&typeof r.selling_price_bdt_including_vat==="number"&&
        typeof r.selling_price_bdt_excluding_vat==="number"&&Number.isFinite(r.selling_price_bdt_including_vat)&&
        r.selling_price_bdt_excluding_vat>=0&&r.selling_price_bdt_including_vat>=r.selling_price_bdt_excluding_vat
        ?r.selling_price_bdt_including_vat:"")
      :evidenceNumber(r.selling_price_bdt_excluding_vat)
  }));
}
export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv & CollectorTelemetryEnv;
  const session=await getStaffSession(env,request,false,{throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); });
  if(!session) throw new Response("Unauthorized",{status:401});
  if(!hasPermission(session,"btrc.dis.view")) throw new Response("Forbidden",{status:403});
  const url=new URL(request.url),format=url.searchParams.get("format");
  const requestedVat=url.searchParams.get("vat_basis")||"excluding";
  if(!["excluding","including"].includes(requestedVat))throw new Response("Invalid VAT price basis",{status:400,headers:reportHeaders});
  const includingVat=requestedVat==="including",canVatView=hasPermission(session,disVatView);
  if(includingVat&&!canVatView)throw new Response("VAT permission required",{status:403,headers:reportHeaders});
  const headers=includingVat?[...HEADERS.slice(0,-1),grossHeader]:[...HEADERS];
  if(["csv","pdf","json"].includes(format||"")&&!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
  await requireTenantReportAccess(env,session);
  const period=readReportPeriod(url.searchParams,previousCompleteBdMonth()),month=period.month;
  // Index metadata only; never reconstruct historical rows from customers.
  const {results:months=[]}=await env.DB.prepare("SELECT report_month,subscriber_count,session_count,generated_at,status FROM btrc_dis_monthly_reports ORDER BY report_month DESC LIMIT 601").all<{report_month:string;subscriber_count:number;session_count:number;generated_at:string;status:string}>();
  if(months.length>600)throw new Response("Archive exceeds bounded report index",{status:422,headers:reportHeaders});
  const localReports = new Map<string,{report_json:string;generated_at:string;session_count:number}>();
  if(env.COLLECTOR_TELEMETRY_MODE){
    try{
      const {readBtrcSnapshots}=await import("../lib/collector-telemetry.server");
      const reports=await readBtrcSnapshots(env);
      if(period.period==="monthly"&&month&&!reports.some(row=>row.event_id===month))reports.push(...await readBtrcSnapshots(env,month));
      // The existing collector archive returns up to 60 snapshots, matching
      // existing five-year retention; do not imply data outside it survives.
      for(const row of reports){
        if(!validMonth(row.event_id)||!row.payload||typeof row.payload!=="object")continue;
        const payload=row.payload as {subscriber_count?:number;session_count?:number;status?:string};
        const sessions=Number(payload.session_count)||0;
        localReports.set(row.event_id,{report_json:JSON.stringify(payload),generated_at:row.received_at,session_count:sessions});
        const saved={report_month:row.event_id,subscriber_count:Number(payload.subscriber_count)||0,session_count:sessions,generated_at:row.received_at,status:payload.status||"generated"};
        const index=months.findIndex(item=>item.report_month===row.event_id);if(index<0)months.push(saved);else months[index]=saved;
      }
      months.sort((a,b)=>b.report_month.localeCompare(a.report_month));
    }catch{throw new Response("Monthly report archive unavailable.",{status:503,headers:reportHeaders});}
  }
  const selected=months.filter(m=>periodContainsMonth(period,m.report_month)).sort((a,b)=>a.report_month.localeCompare(b.report_month));
  // Keep the original direct monthly bookmark lookup for a stored month even
  // if the metadata index was incomplete. No fabricated missing snapshots.
  if(period.period==="monthly"&&month&&!selected.length&&localReports.has(month))throw new Response("Monthly report metadata invalid",{status:503,headers:reportHeaders});
  let rows:Row[]=[],generatedAt:string|null=null,sessionCount=0;
  for(const item of selected){
    const snapshot=localReports.get(item.report_month)??await env.DB.prepare("SELECT report_json,generated_at,session_count FROM btrc_dis_monthly_reports WHERE report_month=?").bind(item.report_month).first<{report_json:string;generated_at:string;session_count:number}>();
    if(!snapshot)throw new Response("Monthly report unavailable",{status:503,headers:reportHeaders});
    try{rows.push(...snapshotRows(snapshot.report_json,item.report_month,includingVat));}
    catch{throw new Response("Saved BTRC report data is invalid.",{status:500,headers:reportHeaders});}
    if(rows.length>10000)throw new Response("Narrow the report period; no partial report generated",{status:422,headers:reportHeaders});
    sessionCount+=Number(snapshot.session_count||0);
    if(!generatedAt||snapshot.generated_at>generatedAt)generatedAt=snapshot.generated_at;
  }
  rows=rows.map((row,i)=>({...row,Sl:i+1}));
  const vatMissing=includingVat?rows.filter(row=>row[grossHeader]==="").length:0;
  if(["csv","pdf","json"].includes(format||"")){
    if(!selected.length)throw new Response("Monthly BTRC report not found.",{status:404,headers:reportHeaders});
    if(vatMissing)throw new Response("Some stored prices lack certified VAT evidence. No partial export generated.",{status:409,headers:reportHeaders});
    const filename="BTRC-DIS-"+reportName(period)+(includingVat?"-Internal-Including-VAT":""),cells=rows.map(row=>headers.map(h=>row[h]));
    if(format==="json")return Response.json({month,period,snapshotMonths:selected.map(m=>m.report_month),rows},{headers:{...reportHeaders,"Content-Disposition":'attachment; filename="'+filename+'.json"'}});
    return format==="csv"?csvReport(headers,cells,filename):await brandedPdfReport(env,headers,cells,filename,"BTRC DIS "+reportName(period)+(includingVat?" · Internal including VAT":""));
  }
  return {month,period,selectedMonths:selected.map(m=>m.report_month),months,rows,generatedAt,sessionCount,subscriberMonths:rows.length,headers,includingVat,canVatView,vatMissing,canExport:hasPermission(session,"btrc.dis.export"),manualMonth:previousCompleteBdMonth(),manualStatus:(url.searchParams.get("test")||"").slice(0,50)};
}
export default function BtrcDisReport() {
  const {t}=useUiLanguage();
  const d=useLoaderData<typeof loader>();
  const download=(format:string)=>{const p=periodQuery(d.period);p.set("format",format);p.set("report","dis");if(d.includingVat)p.set("vat_basis","including");return "/reports/btrc-export?"+p.toString()};
  return <main className="erp-fluid-workspace" style={{minWidth:0,display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:14,color:"var(--color-text-main)"}}>
    <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}>
      <div><small>{t("JupiterBD ERP / BTRC")}</small><h1 style={{margin:"6px 0"}}>{t("BTRC Monthly DIS Report")}</h1><small>{t("Automatic monthly snapshot · Excel-compatible CSV · 11 columns")}</small></div>
      {d.selectedMonths.length>0&&d.canExport&&!d.vatMissing?<div style={{display:"flex",gap:8,flexWrap:"wrap"}}><a href={download("csv")} style={primary}>{t("Download CSV")}</a><a href={download("pdf")} style={primary}>{t("Download PDF")}</a><a href={download("json")} style={primary}>{t("Download JSON")}</a></div>:null}
    </header>
    <section style={panel}>
      <form method="get" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}>
        <label style={lab}>{t("Period")}<select name="period" defaultValue={d.period.period} style={field}>{["monthly","yearly","custom","lifetime"].map(p=><option key={p} value={p}>{t(p)}</option>)}</select></label><label style={lab}>{t("Saved monthly report")}<select name="month" defaultValue={d.month} style={field}><option value="">{t("Select month")}</option>{d.months.map(x=><option key={x.report_month} value={x.report_month}>{x.report_month} · {Number(x.subscriber_count).toLocaleString("en-BD")} {t("clients")}</option>)}</select></label>
        <label style={lab}>{t("Year")}<input name="year" type="number" min="1" max="9999" defaultValue={d.period.year} style={field}/></label><label style={lab}>{t("From Date")}<input name="from" type="date" defaultValue={d.period.from} style={field}/></label><label style={lab}>{t("To Date")}<input name="to" type="date" defaultValue={d.period.to} style={field}/></label>{d.canVatView&&<label style={lab}>{t("Report price basis")}<select name="vat_basis" defaultValue={d.includingVat?"including":"excluding"} style={field}><option value="excluding">{t("Excluding VAT (official format)")}</option><option value="including">{t("Including VAT (internal)")}</option></select></label>}<button style={primary}>{t("View Report")}</button>
      </form>
      {d.canExport?<Form method="post" style={{marginTop:12,display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}><input type="hidden" name="month" value={d.manualMonth}/><button type="submit" style={primary}>{t("Generate previous month")} ({d.manualMonth})</button><small>{t("Admin only · previous completed Bangladesh month · existing snapshot is preserved")}</small></Form>:null}
      {d.manualStatus?<small role="status">{t("Manual report result")}: {d.manualStatus}</small>:null}
      <div style={{marginTop:12,borderTop:"1px solid var(--surface-border)",paddingTop:10}}>
        <b>{t("Saved reports (up to 60 months)")}</b>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:8}}>{d.months.map(x=><a key={x.report_month} href={"/reports/btrc-dis?month="+encodeURIComponent(x.report_month)+(d.includingVat?"&vat_basis=including":"")} style={link}>{x.report_month} · {Number(x.subscriber_count).toLocaleString("en-BD")}</a>)}</div>
      </div>
    </section>
    {d.vatMissing>0&&<aside role="status" style={panel}>{d.vatMissing} {t("stored prices lack certified VAT evidence; no partial export.")}</aside>}
    {d.selectedMonths.length>0?<><aside style={{padding:12,border:"1px solid var(--surface-border)",borderRadius:9,background:"var(--bg-surface)",fontSize:12,color:"var(--color-text-main)"}}><b>{reportName(d.period)}</b> · {d.rows.length.toLocaleString("en-BD")} {t(d.period.period==="monthly"?"unique clients":"subscriber-month records")} · {d.sessionCount.toLocaleString("en-BD")} {t("qualifying PPPoE sessions")} · {t("generated")} {d.generatedAt?new Date(d.generatedAt).toLocaleString("en-BD",{timeZone:"Asia/Dhaka"}):t("time unavailable")} {t("Bangladesh time.")} {t("Saved complete monthly snapshots only; no partial-month or missing-period reconstruction.")} {d.selectedMonths.join(", ")}</aside>
    <section style={panel}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><b>{t("CSV Preview")}</b><small>{d.rows.length.toLocaleString("en-BD")} {t("records")} · 11 {t("columns")}</small></div><div style={{overflow:"auto",maxWidth:"100%",maxHeight:650,marginTop:10}}><table style={{borderCollapse:"collapse",minWidth:1250,width:"100%",fontSize:11}}><thead style={{position:"sticky",top:0,background:"var(--color-primary)",color:"var(--color-on-primary,white)"}}><tr>{d.headers.map(h=><th key={h} style={{padding:8,textAlign:"left",whiteSpace:"nowrap"}}>{t(h)}</th>)}</tr></thead><tbody>{d.rows.map((r,i)=><tr key={i} style={{background:i%2?"var(--bg-surface)":"var(--bg-surface)"}}>{d.headers.map(h=><td key={h} style={{padding:7,borderBottom:"1px solid var(--surface-border)",whiteSpace:"nowrap"}}>{r[h]===""?"—":String(r[h])}</td>)}</tr>)}{!d.rows.length?<tr><td colSpan={11} style={{padding:18}}>{t("No qualifying subscribers were recorded for this month.")}</td></tr>:null}</tbody></table></div></section></>:<section style={panel}>{t("When a monthly report is generated automatically, the saved month will appear here. Open a report to download its CSV.")}</section>}
    <small style={{color:"var(--color-text-muted)"}}>{t("Snapshot retention")}: 1,825 {t("days")} (5 {t("years")}). {t("CSV contains the exact 11 supplied columns. Historical client/package/IP fields use the values available when the monthly snapshot is generated; they are not reconstructed from historical profile changes.")}</small>
  </main>;
}
const panel:React.CSSProperties={minWidth:0,background:"var(--bg-surface)",border:"1px solid var(--surface-border)",borderRadius:10,padding:13};
const lab:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700};
const field:React.CSSProperties={height:38,padding:"0 9px",border:"1px solid var(--surface-border)",borderRadius:7,background:"var(--bg-surface)",minWidth:220};
const primary:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",height:37,padding:"0 13px",border:0,borderRadius:7,background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",fontWeight:700,textDecoration:"none",cursor:"pointer"};
const link:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",height:32,padding:"0 9px",border:"1px solid var(--surface-border)",borderRadius:7,background:"var(--bg-surface)",color:"var(--color-text-main)",fontWeight:650,textDecoration:"none",cursor:"pointer"};
