import {btrcCurrentSubscriberSelect} from "../lib/permanent-discount.server";
import {cascade} from "../lib/cascade.server";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {customerReportScope,reportHeaders} from "../lib/btrc-reporting.server";
import { PAGE_SIZE, headers, readFilters, validDate, validMonth, whereFor, baseSql, toRow } from "../lib/btrc-client-report-data";


export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request,false,{throwOnError:true})
  .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); });
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"btrc.dis.view"))throw new Response("Forbidden",{status:403});
 const url=new URL(request.url);const f=readFilters(url);
 if(!validDate(f.from)||!validDate(f.to)||!validMonth(f.month)||(f.from&&f.to&&f.from>f.to))throw new Response("Invalid date filter",{status:400});
 if(["csv","pdf"].includes(url.searchParams.get("format")||"")){
  if(!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
  const downloadUrl=new URL("/reports/btrc-client-detail.csv",url);
  downloadUrl.search=url.search;if(url.searchParams.get("format")==="csv")downloadUrl.searchParams.delete("format");
  return Response.redirect(downloadUrl.toString(),302);
 }
 const scope=await customerReportScope(env,session),filters=whereFor(f),sql=filters.sql+" AND "+scope.sql,values=[...filters.values,...scope.values];
 const count=await env.DB.prepare("SELECT COUNT(*) AS total"+baseSql+sql).bind(...values).first<{total:number}>();
 const total=Number(count?.total||0),pages=Math.max(1,Math.ceil(total/PAGE_SIZE)),page=Math.min(f.page,pages);
 const [rows,zones,subZones,boxes,servers,types,connections]=await Promise.all([
  env.DB.prepare((await btrcCurrentSubscriberSelect(env.DB))+baseSql+sql+" ORDER BY c.id DESC LIMIT ? OFFSET ?").bind(...values,PAGE_SIZE,(page-1)*PAGE_SIZE).all<any>(),
  env.DB.prepare("SELECT DISTINCT z.id,z.name"+baseSql+" WHERE c.archived_at IS NULL AND z.status='active' AND "+scope.sql+" ORDER BY z.name").bind(...scope.values).all<any>(),
  env.DB.prepare("SELECT DISTINCT sz.id,sz.name,sz.parent_id"+baseSql+" WHERE c.archived_at IS NULL AND sz.status='active' AND "+scope.sql+" ORDER BY sz.name").bind(...scope.values).all<any>(),
  env.DB.prepare("SELECT DISTINCT b.id,b.name,b.parent_id"+baseSql+" WHERE c.archived_at IS NULL AND b.status='active' AND "+scope.sql+" ORDER BY b.name").bind(...scope.values).all<any>(),
  env.DB.prepare("SELECT DISTINCT c.server_name AS name FROM customers c WHERE c.archived_at IS NULL AND c.server_name IS NOT NULL AND c.server_name!='' AND "+scope.sql+" ORDER BY c.server_name").bind(...scope.values).all<any>(),
  env.DB.prepare("SELECT DISTINCT c.client_type AS name FROM customers c WHERE c.archived_at IS NULL AND c.client_type IS NOT NULL AND c.client_type!='' AND "+scope.sql+" ORDER BY c.client_type").bind(...scope.values).all<any>(),
  env.DB.prepare("SELECT DISTINCT c.connection_type AS name FROM customers c WHERE c.archived_at IS NULL AND c.connection_type IS NOT NULL AND c.connection_type!='' AND "+scope.sql+" ORDER BY c.connection_type").bind(...scope.values).all<any>()
 ]);

 return {filters:f,rows:(rows.results||[]).map((r:any)=>({id:r.id,cells:toRow(r)})),total,page,pages,pageSize:PAGE_SIZE,zones:zones.results||[],subZones:subZones.results||[],boxes:boxes.results||[],servers:servers.results||[],types:types.results||[],connections:connections.results||[],netTariff:scope.netTariff,canExport:hasPermission(session,"btrc.dis.export")&&(await cascade(env,session)).allowed.has("btrc_logs.export")};
}
export default function BtrcDetailedClientReport(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();const f=d.filters;
 const params=new URLSearchParams(Object.entries(f).filter(([k,v])=>k!=="page"&&v!=="").map(([k,v])=>[k,String(v)]));
 const csv="/reports/btrc-client-detail.csv?"+params.toString();
 const pdf=csv+(params.size?"&":"")+"format=pdf";
 const input:React.CSSProperties={width:"100%",minWidth:0,height:39,padding:"0 9px",border:"1px solid var(--surface-border)",borderRadius:8,background:"var(--bg-surface)",color:"var(--color-text-main)"};
 const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"var(--color-text-main)"};
 const select=(name:string,items:any[],value:string,placeholder:string)=> <select name={name} defaultValue={value} style={input}><option value="">{t(placeholder)}</option>{items.map((x:any)=><option key={x.id??x.name} value={x.id??x.name}>{x.name}</option>)}</select>;
 const cell:React.CSSProperties={padding:"9px 10px",borderBottom:"1px solid var(--surface-border)",fontSize:11,whiteSpace:"nowrap",color:"var(--color-text-main)"};
 const query=(page:number)=>{const p=new URLSearchParams(params);p.set("page",String(page));return "/reports/btrc-client-detail?"+p.toString();};
 return <main style={{display:"grid",gap:14,color:"var(--color-text-main)"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><small>{t("BTRC Report")}</small><h1 style={{margin:"5px 0",fontSize:24}}>{t("BTRC Detailed Client Report")}</h1><small>{t("Filterable subscriber register · server-side pagination")}</small></div>{d.canExport?<div style={{display:"flex",gap:12}}><a href={csv}>{t("Download CSV")}</a><a href={pdf}>{t("Download PDF")}</a></div>:null}</header>
  <section style={{background:"var(--bg-surface)",border:"1px solid var(--surface-border)",borderRadius:12,padding:14}}>
   <form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}>
    <label style={label}>{t("Search")}<UnifiedSearchBar name="q" defaultValue={f.q} placeholder={t("Code, PPPoE, name, mobile…")} /></label>
    <label style={label}>{t("User Type")}{select("clientType",d.types,f.clientType,"All client types")}</label>
    <label style={label}>{t("Connection Type")}{select("connectionType",d.connections,f.connectionType,"All connections")}</label>
    <label style={label}>{t("Server / POP")}{select("server",d.servers,f.server,"All servers")}</label>
    <label style={label}>{t("Status")}<select name="status" defaultValue={f.status} style={input}><option value="">{t("All statuses")}</option>{["active","inactive","left","blocked"].map(x=><option key={x} value={x}>{t(x)}</option>)}</select></label>
    <label style={label}>{t("Zone")}{select("zone",d.zones,f.zone,"All zones")}</label>
    <label style={label}>{t("Sub Zone")}{select("subZone",d.subZones,f.subZone,"All sub zones")}</label>
    <label style={label}>{t("Box")}{select("box",d.boxes,f.box,"All boxes")}</label>
    <label style={label}>{t("Allocated IP Type")}<select name="ipType" defaultValue={f.ipType} style={input}><option value="">{t("All")}</option><option value="assigned">{t("IP assigned")}</option><option value="unassigned">{t("No IP")}</option></select></label>
    <label style={label}>{t("Report Month")}<input type="month" name="month" defaultValue={f.month} style={input}/></label>
    <label style={label}>{t("Activation From")}<input type="date" name="from" defaultValue={f.from} style={input}/></label>
    <label style={label}>{t("Activation To")}<input type="date" name="to" defaultValue={f.to} style={input}/></label>
    <div style={{display:"flex",gap:8,alignItems:"end"}}><button style={{height:39,padding:"0 17px",border:0,borderRadius:8,background:"var(--color-primary)",color:"var(--color-on-primary,white)",fontWeight:750,cursor:"pointer"}}>{t("Apply Filters")}</button><a href="/reports/btrc-client-detail" style={{height:39,display:"grid",placeItems:"center",padding:"0 12px",border:"1px solid var(--surface-border)",borderRadius:8}}>{t("Reset")}</a></div>
   </form>
  </section>
  <section style={{background:"var(--bg-surface)",border:"1px solid var(--surface-border)",borderRadius:12,padding:12}}>
   <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:10}}><b>{d.total.toLocaleString("en-BD")} {t("matching clients")}</b><small>{t("Page")} {d.page} {t("of")} {d.pages} · {d.pageSize} {t("per page")}</small></div>
   <div style={{overflow:"auto",maxHeight:650}}><table style={{borderCollapse:"collapse",minWidth:1800,width:"100%"}}><thead style={{position:"sticky",top:0,zIndex:1,background:"var(--color-primary)",color:"var(--color-on-primary,white)"}}><tr>{headers.map(h=><th key={h} style={{padding:"10px 9px",fontSize:11,textAlign:"left",whiteSpace:"nowrap"}}>{t(h)}</th>)}</tr></thead><tbody>{d.rows.map((r:any)=><tr key={r.id}>{r.cells.map((v:any,i:number)=><td key={i} style={cell}>{v===""||v==null?"—":String(v)}</td>)}</tr>)}{!d.rows.length?<tr><td colSpan={headers.length} style={{padding:24,textAlign:"center"}}>{t("No clients match the selected filters.")}</td></tr>:null}</tbody></table></div>
   <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginTop:12}}><span style={{fontSize:12,color:"var(--color-text-muted)"}}>{t("Showing")} {d.rows.length?((d.page-1)*d.pageSize+1):0}–{Math.min(d.page*d.pageSize,d.total)} {t("of")} {d.total}</span><div style={{display:"flex",gap:7}}><a href={query(Math.max(1,d.page-1))} aria-disabled={d.page<=1} style={{padding:"7px 11px",border:"1px solid var(--surface-border)",borderRadius:7,opacity:d.page<=1?.4:1}}>{t("Previous")}</a><a href={query(Math.min(d.pages,d.page+1))} aria-disabled={d.page>=d.pages} style={{padding:"7px 11px",border:"1px solid var(--surface-border)",borderRadius:7,opacity:d.page>=d.pages?.4:1}}>{t("Next")}</a></div></div>
  </section>
  {!d.netTariff&&<p role="status" style={{color:"var(--color-text-muted)"}}>{t("Net tariff not certified; VAT-exclusive selling price is unavailable.")}</p>}
  <small style={{color:"var(--color-text-muted)"}}>{t("Archived customers, confirmed synthetic customers and invalid or future activation dates are excluded. Unknown connectivity type and division are blank; historical DIS snapshots remain separate.")}</small>
 </main>;
}
