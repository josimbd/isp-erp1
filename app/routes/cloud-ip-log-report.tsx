import {cascade} from "../lib/cascade.server";
import { UnifiedSearchBar, SearchButton } from "../components/UnifiedSearchBar";
import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData } from "react-router";
import { logContext, readLogRows, readLogRouters, readLogExportHistory, noStore } from "../lib/cloud-ip-log.server";
import { LOG_HEADERS, PAGE_SIZE, rowCells } from "../lib/cloud-ip-log-query";
import { useUiLanguage } from "../lib/use-ui-language";
export const headers=()=>noStore;
export async function loader(args:LoaderFunctionArgs){
  const ctx=await logContext(args);
  const canExport=ctx.canExport&&(await cascade(ctx.env,ctx.session)).allowed.has("btrc_logs.export");
  try {
    const [routers,records,history]=await Promise.all([
      readLogRouters(ctx),
      ctx.filters.start?readLogRows(ctx,PAGE_SIZE+1,(ctx.filters.page-1)*PAGE_SIZE):[],
      canExport?readLogExportHistory(ctx).then(rows=>({rows,unavailable:false})).catch(()=>({rows:[],unavailable:true})):{rows:[],unavailable:false},
    ]);
    return {filters:ctx.filters,routers,rows:records.slice(0,PAGE_SIZE),hasNext:records.length>PAGE_SIZE,canExport,history};
  }catch{throw new Response("Log source temporarily unavailable",{status:503,headers:noStore});}
}
const input={padding:"8px",border:"1px solid #94a3b8",borderRadius:7,background:"transparent",color:"inherit",width:"100%",minWidth:0,boxSizing:"border-box" as const};
const card={border:"1px solid #94a3b855",borderRadius:10,padding:12};
export default function CloudIpLogReport(){
  const {t}=useUiLanguage();
  const {filters:f,routers,rows,hasNext,canExport,history}=useLoaderData<typeof loader>();
  const params=(page?:number)=>{const p=new URLSearchParams();for(const [k,v] of Object.entries(f))if(v&&k!=="start"&&k!=="end"&&k!=="page")p.set(k,String(v));if(page)p.set("page",String(page));return p.toString();};
  const field=(name:"user"|"router_ip"|"mac"|"source_ip"|"source_port"|"destination_ip"|"destination_port"|"nat_ip"|"nat_port",label:string)=><label style={{display:"grid",gap:5,fontSize:12}}>{t(label)}<UnifiedSearchBar name={name} defaultValue={f[name]} maxLength={128} separateButton /></label>;
  return <main style={{display:"grid",gap:12,padding:12,minWidth:0}}>
    <header><small>{t("Report")} / BTRC</small><h1>{t("Cloud IP Log Report")}</h1><p>{t("Search stored connection metadata by exact values and time (Asia/Dhaka). Flow and NAT records are separate sources.")}</p></header>
    <section style={card}><strong>{t("Router source configuration")}</strong><p>{t("Enabled in ERP does not prove an external collector is sending logs.")}</p>
      {routers.length===0?<p>{t("No accounting routers in your access scope.")}</p>:<div style={{display:"flex",flexWrap:"wrap",gap:8}}>{routers.map(r=><span key={r.id} style={{...card,padding:8,fontSize:12}}>{r.name} · Flow: {r.accounting_enabled&&r.flow_enabled?t("Enabled"):t("Disabled")} · NAT: {r.accounting_enabled&&r.nat_enabled?t("Enabled"):t("Disabled")}</span>)}</div>}
      <p><Link to="/network/accounting">{t("Existing BTRC Log")}</Link></p>
    </section>
    <Form method="get" key={params(f.page)} style={{...card,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(155px,1fr))",gap:10}}>
      <label style={{fontSize:12}}>{t("Source")}<select name="source" defaultValue={f.source} style={input}><option value="flows">Flow</option><option value="nat">NAT</option></select></label>
      <label style={{fontSize:12}}>{t("Router")}<select name="router_id" defaultValue={f.router_id} style={input}><option value="">{t("All Routers")}</option>{routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <label style={{fontSize:12}}>{t("From (Dhaka)")}<input required name="from" type="datetime-local" step="1" defaultValue={f.from} style={input}/></label>
      <label style={{fontSize:12}}>{t("To (Dhaka)")}<input required name="to" type="datetime-local" step="1" defaultValue={f.to} style={input}/></label>
      {field("user","User / PPPoE")}{field("router_ip","Router IP (session NAS)")}{field("mac","MAC (session caller ID)")}{field("source_ip","Source IP")}{field("source_port","Source Port")}{field("destination_ip","Destination IP")}{field("destination_port","Destination Port")}{field("nat_ip","NAT IP")}{field("nat_port","NAT Port")}
      <label style={{fontSize:12}}>{t("Protocol")}<select name="protocol" defaultValue={f.protocol} style={input}><option value="">{t("All")}</option>{["tcp","udp","icmp","icmpv6","gre","esp","other"].map(p=><option key={p} value={p}>{p.toUpperCase()}</option>)}</select></label>
      <div style={{display:"flex",alignItems:"end",gap:9}}><SearchButton type="submit" /><Link to="/reports/btrc-ip-log">{t("Reset")}</Link></div>
    </Form>
    <section style={card}><div style={{display:"flex",flexWrap:"wrap",justifyContent:"space-between",gap:8}}><strong>{t("Jupiter Online Log Report")}</strong>{canExport&&f.start&&<div style={{display:"flex",gap:12,flexWrap:"wrap"}}><a href={"/reports/btrc-ip-log.csv?"+params()}>{t("Download CSV")}</a><a href={"/reports/btrc-ip-log.xlsx?"+params()}>{t("Download Excel")}</a><a href={"/reports/btrc-ip-log.print?"+params()+"&format=pdf"}>{t("Download PDF")}</a><a href={"/reports/btrc-ip-log.print?"+params()} target="_blank" rel="noopener noreferrer">{t("Print / Save PDF")}</a><small>{t("Maximum 1,000 matching records per export")}</small></div>}</div>
      <p style={{fontSize:12}}>{t("Router IP and MAC are shown only when matching historical PPPoE session evidence exists (NAS IP and caller ID). Missing fields stay blank; no live IP substitution.")}</p>
      <div style={{overflowX:"auto"}}><table style={{borderCollapse:"collapse",width:"100%",minWidth:1000,fontSize:12}}><thead><tr>{LOG_HEADERS.map((h,i)=><th key={i} style={{textAlign:"left",padding:7,border:"1px solid #94a3b866"}}>{t(h)}</th>)}</tr></thead><tbody>
      {rows.map(row=><tr key={row.id}>{rowCells(row).map((v,i)=><td key={i} style={{padding:7,border:"1px solid #94a3b866",overflowWrap:"anywhere"}}>{v??"—"}</td>)}</tr>)}
      {!rows.length&&<tr><td colSpan={11} style={{padding:14}}>{f.start?t("No matching stored records. Collector connectivity is not verified by this result."):t("Select a time range to search.")}</td></tr>}
      </tbody></table></div>
      <nav style={{display:"flex",gap:12,marginTop:12}}>{f.page>1&&<Link to={"?"+params(f.page-1)}>{t("Previous")}</Link>}<span>{t("Page")} {f.page} · {rows.length} {t("records")}</span>{hasNext&&f.page<200&&<Link to={"?"+params(f.page+1)}>{t("Next")}</Link>}</nav>
    </section>
    {canExport&&<section style={card}><strong>{t("My Report Export History")}</strong><p style={{fontSize:12}}>{t("Prepared reports only; browser downloads and printing cannot be confirmed. Reload to refresh this list.")}</p>{history.unavailable?<p role="alert">{t("Export history temporarily unavailable.")}</p>:history.rows.length?<div style={{overflowX:"auto"}}><table style={{width:"100%",textAlign:"left",fontSize:12}}><thead><tr>{["Prepared at (UTC)","Format","Source","Records"].map(x=><th key={x}>{t(x)}</th>)}</tr></thead><tbody>{history.rows.map(h=><tr key={h.id}><td>{h.created_at}</td><td>{h.format}</td><td>{h.source}</td><td>{h.rows}</td></tr>)}</tbody></table></div>:<p>{t("No prepared exports recorded.")}</p>}</section>}
    <small>{t("Only existing metadata is searched. This page cannot activate or alter a router, collector, or billing service.")}</small>
  </main>;
}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
