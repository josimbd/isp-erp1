import { useUiLanguage } from "../lib/use-ui-language";
import type { LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData } from "react-router";
import {hiddenPortalSections} from "../lib/portal-sections.server";
import { getClientSession } from "../lib/client-auth.server";
import type { AuthEnv } from "../lib/auth.server";

type Range = "day" | "week" | "month";
type UsageRow = { period: string; upload_bytes: number; download_bytes: number; sample_count: number; first_sample: string; last_sample: string };

function csvCell(value: unknown) {
 const raw=String(value??"");
 const safe=/^\s*[=+@-]/.test(raw)?"'"+raw:raw;
 return '"'+safe.replaceAll('"','""')+'"';
}
function rangeParams(value: string) {
 const range: Range=value==="day"||value==="week"||value==="month"?value:"week";
 const window=range==="day"?"-1 day":range==="week"?"-7 days":"-30 days";
 const period=range==="day"?"%Y-%m-%d %H:00":"%Y-%m-%d";
 return {range,window,period};
}
export async function loader({context,request}:LoaderFunctionArgs) {
 const env=context.cloudflare.env as AuthEnv;
 const client=await getClientSession(env,request);
 if(!client)throw redirect("/client/login");
 const access=await env.DB.prepare("SELECT is_enabled FROM customer_usage_graph_access WHERE customer_id=?").bind(client.customerId).first<{is_enabled:number}>();
 if(access&&Number(access.is_enabled)===0)throw new Response("Your usage graph is not enabled for this account.",{status:403});
 if((await hiddenPortalSections(env.DB)).includes("usage"))throw new Response("The usage graph is switched off by your ISP.",{status:403});
 const url=new URL(request.url);
 const {range,window,period}=rangeParams(url.searchParams.get("range")||"");
 // No customer_id, router_id, PPP username or raw network IP is accepted.
 // Customer identity comes solely from the existing authenticated portal session.
 const query="SELECT strftime('"+period+"',datetime(sampled_at,'+6 hours')) AS period, "+
  "COALESCE(SUM(upload_bytes_delta),0) AS upload_bytes, COALESCE(SUM(download_bytes_delta),0) AS download_bytes, "+
  "COUNT(*) AS sample_count, MIN(sampled_at) AS first_sample, MAX(sampled_at) AS last_sample "+
  "FROM network_pppoe_usage_samples WHERE customer_id=? AND datetime(sampled_at)>=datetime('now',?) "+
  "GROUP BY period ORDER BY period ASC LIMIT 800";
 const {results}=await env.DB.prepare(query).bind(client.customerId,window).all<UsageRow>();
 const rows=(results||[]).map(r=>({...r,upload_bytes:Number(r.upload_bytes||0),download_bytes:Number(r.download_bytes||0),sample_count:Number(r.sample_count||0)}));
 if(url.searchParams.get("format")==="csv"){
  const columns=["Period (Asia/Dhaka)","Download Bytes","Upload Bytes","Records","First Sample (UTC)","Last Sample (UTC)"];
  const csv=[columns.map(csvCell).join(","),...rows.map(r=>[r.period,r.download_bytes,r.upload_bytes,r.sample_count,r.first_sample,r.last_sample].map(csvCell).join(","))].join("\r\n");
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-my-usage-'+range+'.csv"',"Cache-Control":"private, no-store"}});
 }
 return {range,rows,clientName:client.name,totalDownload:rows.reduce((sum,r)=>sum+r.download_bytes,0),totalUpload:rows.reduce((sum,r)=>sum+r.upload_bytes,0)};
}
const panel:React.CSSProperties={background:"#fff",padding:16,border:"1px solid #dbe5ed",borderRadius:12};
const bytes=(value:number)=>value>=1073741824?(value/1073741824).toFixed(2)+" GB":value>=1048576?(value/1048576).toFixed(2)+" MB":(value/1024).toFixed(1)+" KB";
function UsageChart({rows}:{rows:UsageRow[]}){
 const {t}=useUiLanguage();
 if(!rows.length)return <p style={{fontSize:13,color:"#64748b",margin:0}}>{t("No verified usage samples for this period. The graph will show data only after subscriber accounting is collected.")}</p>;
 const W=850,H=290,L=65,R=18,T=24,B=45;
 const max=Math.max(1,...rows.flatMap(r=>[r.upload_bytes,r.download_bytes]));
 const step=(W-L-R)/rows.length,bar=Math.min(18,Math.max(3,step*.34));
 const y=(n:number)=>T+(1-n/max)*(H-T-B);
 return <div style={{width:"100%",overflowX:"auto"}}>
  <svg viewBox={"0 0 "+W+" "+H} role="img" aria-label={t("My own PPPoE upload and download usage over time")} style={{display:"block",width:"100%",minWidth:320,height:"auto"}}>
   {[0,1,2,3,4].map(i=><g key={i}>
    <line x1={L} x2={W-R} y1={T+i*(H-T-B)/4} y2={T+i*(H-T-B)/4} stroke="#e2e8f0"/>
    <text x={L-8} y={T+4+i*(H-T-B)/4} textAnchor="end" fontSize={10} fill="#64748b">{bytes(max*(1-i/4))}</text>
   </g>)}
   {rows.map((r,i)=>{const center=L+step*i+step/2;const xLabel=i===0||i===rows.length-1||i%Math.max(1,Math.ceil(rows.length/8))===0;return <g key={r.period}>
    <rect x={center-bar-2} y={y(r.download_bytes)} width={bar} height={Math.max(0,H-B-y(r.download_bytes))} rx={2} fill="#0284c7"><title>{t("Download")+" "+bytes(r.download_bytes)+" · "+r.period+" BDT"}</title></rect>
    <rect x={center+2} y={y(r.upload_bytes)} width={bar} height={Math.max(0,H-B-y(r.upload_bytes))} rx={2} fill="#7c3aed"><title>{t("Upload")+" "+bytes(r.upload_bytes)+" · "+r.period+" BDT"}</title></rect>
    {xLabel?<text x={center} y={H-18} textAnchor="middle" fill="#64748b" fontSize={9}>{r.period.slice(5)}</text>:null}
   </g>})}
  </svg>
  <div style={{display:"flex",gap:16,fontSize:12,color:"#475569",flexWrap:"wrap"}}><span style={{color:"#0284c7"}}>● {t("Download")}</span><span style={{color:"#7c3aed"}}>● {t("Upload")}</span><span>{rows.reduce((sum,r)=>sum+r.sample_count,0).toLocaleString()} {t("actual usage records")}</span></div>
 </div>;
}
export default function ClientUsageGraph(){
 const d=useLoaderData<typeof loader>();
 const {t}=useUiLanguage();
 return <main style={{maxWidth:1100,margin:"24px auto",padding:"0 14px",display:"grid",gap:14,color:"#173047"}}>
  <header><a href="/client" style={{color:"#0369a1",fontSize:13}}>← {t("Customer Portal")}</a><h1 style={{fontSize:23,margin:"10px 0 5px"}}>{t("My Internet Usage Graph")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{t("Only your authenticated connection · Bangladesh time (UTC+06) · Verified PPPoE accounting records")}</p></header>
  <section style={panel}><div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",justifyContent:"space-between"}}>
   <form method="get" style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><label style={{fontSize:12,fontWeight:700}}>{t("Period")} <select name="range" defaultValue={d.range} style={{padding:9,border:"1px solid #cbd5e1",borderRadius:8}}><option value="day">{t("Last 24 hours (hourly)")}</option><option value="week">{t("Last 7 days (daily)")}</option><option value="month">{t("Last 30 days (daily)")}</option></select></label><button style={{padding:"10px 14px",border:0,borderRadius:8,background:"#174761",color:"#fff",fontWeight:700}}>{t("Show")}</button></form>
   <a href={"/client/usage?range="+encodeURIComponent(d.range)+"&format=csv"} style={{padding:"9px 12px",border:"1px solid #cbd5e1",borderRadius:8,fontWeight:700,fontSize:12}}>{t("Export My Data (CSV)")}</a>
  </div></section>
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12}}>
   <article style={panel}><small>{t("Total Download")}</small><strong style={{display:"block",fontSize:25,marginTop:5}}>{d.rows.length?bytes(d.totalDownload):"—"}</strong></article>
   <article style={panel}><small>{t("Total Upload")}</small><strong style={{display:"block",fontSize:25,marginTop:5}}>{d.rows.length?bytes(d.totalUpload):"—"}</strong></article>
   <article style={panel}><small>{t("Usage Records")}</small><strong style={{display:"block",fontSize:25,marginTop:5}}>{d.rows.reduce((a,r)=>a+r.sample_count,0)}</strong></article>
  </section>
  <section style={panel}><h2 style={{margin:"0 0 10px",fontSize:17}}>{t("Download & Upload History")}</h2><UsageChart rows={d.rows}/><p style={{fontSize:11,color:"#64748b",margin:"14px 0 0"}}>{t("Data shown is the sum of recorded PPPoE byte deltas, not a guaranteed complete billing-grade usage total. Missing intervals are not estimated as zero and are not filled with demonstration values. No other customer's data is available from this page.")}</p></section>
 </main>;
}
