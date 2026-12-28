import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {requireBtrcTenant,csvReport,brandedPdfReport,reportHeaders} from "../lib/btrc-reporting.server";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type Router={id:number;name:string};
type Sample={period:string;samples:number;average_rx_bps:number;average_tx_bps:number;peak_rx_bps:number;peak_tx_bps:number;first_sample:string;last_sample:string};
const panel:React.CSSProperties={background:"var(--bg-surface)",border:"1px solid var(--surface-border)",borderRadius:12,padding:15};
const input:React.CSSProperties={padding:"9px 10px",border:"1px solid var(--surface-border)",borderRadius:8,background:"var(--bg-surface)",color:"var(--color-text-main)",maxWidth:"100%",minWidth:0};
const dateRe=/^\d{4}-\d{2}-\d{2}$/;
const safeDate=(s:string)=>dateRe.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const rate=(value:number)=>(Number(value||0)/1e6).toFixed(2);
// Portable monospaced bar graph for the PDF, using one shared scale across
// recorded days and both directions. The exact data table follows the graph.
// No fabricated values for missing days and no zero substitution for invalid rates.
export function trafficPdfChart(rows:readonly {period:string;average_rx_bps:number;average_tx_bps:number}[]):string[]{
 const valid=(v:number)=>Number.isFinite(v)&&v>=0;
 const maximum=Math.max(0,...rows.flatMap(r=>[r.average_rx_bps,r.average_tx_bps]).filter(valid));
 const width=40;
 const line=(kind:string,value:number)=>{
  if(!valid(value))return kind+"  unavailable";
  const bars=maximum>0?Math.min(width,Math.round(value/maximum*width)):0;
  return kind+"  "+("#".repeat(bars)).padEnd(width," ")+"  "+rate(value)+" Mbps";
 };
 return ["Recorded daily average throughput (RX / TX)","Shared bar scale: 0 to "+rate(maximum)+" Mbps; "+width+" characters.","Only dates with recorded samples are shown.","",...rows.flatMap(r=>[r.period,line("RX",r.average_rx_bps),line("TX",r.average_tx_bps),""])];
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)throw new Response("Authentication required",{status:401});
 if(!hasPermission(session,"btrc.traffic_graph.view"))throw new Response("BTRC traffic graph view permission required",{status:403});
 await requireBtrcTenant(env);
 const isAdmin=(session.role==="admin"||session.role==="super_admin")&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first();
 const url=new URL(request.url);
 const routers=await env.DB.prepare("SELECT DISTINCT r.id,r.name FROM network_ingest_routers r JOIN network_graph_definitions g ON g.device_type='mikrotik' AND g.device_id=r.id AND g.enabled=1 JOIN network_graph_btrc_shares share ON share.graph_id=g.id LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) ORDER BY r.name LIMIT 300").bind(isAdmin?1:0,session.staffId).all<Router>();
 const allRouters=routers.results||[];
 const requested=url.searchParams.get("router_id");
 const routerId=requested?Number(requested):Number(allRouters[0]?.id||0);
 if(requested&&(!Number.isSafeInteger(routerId)||routerId<=0))throw new Response("Invalid router",{status:400});
 if(routerId&&!allRouters.some(r=>Number(r.id)===routerId))throw new Response("Router not available to your assigned branch/POP",{status:403});
 const interfaces=routerId?(await env.DB.prepare("SELECT g.interface_name AS name FROM network_graph_definitions g JOIN network_graph_btrc_shares share ON share.graph_id=g.id WHERE g.device_type='mikrotik' AND g.device_id=? AND g.enabled=1 ORDER BY g.interface_name LIMIT 300").bind(routerId).all<{name:string}>()).results||[]:[];
 const requestedInterface=url.searchParams.get("interface")||"";
 if(requestedInterface&&!interfaces.some(p=>p.name===requestedInterface))throw new Response("This interface graph was not approved for BTRC access",{status:403});
 const selectedInterface=requestedInterface||interfaces[0]?.name||"";
 const dateNow=new Date(Date.now()+6*3600000).toISOString().slice(0,10);
 const sevenDaysAgo=new Date(Date.now()-6*24*3600000+6*3600000).toISOString().slice(0,10);
 const from=url.searchParams.get("from")||sevenDaysAgo,to=url.searchParams.get("to")||dateNow;
 if(!safeDate(from)||!safeDate(to)||Date.parse(from)>Date.parse(to)||Date.parse(to)-Date.parse(from)>365*86400000)throw new Response("Select a valid date range of up to one year",{status:400});
 let samples:Sample[]=[];
 if(routerId&&selectedInterface){
  const result=await env.DB.prepare(
   "SELECT strftime('%Y-%m-%d',datetime(source_timestamp,'+6 hours')) AS period, COUNT(*) AS samples, "+
   "AVG(rx_bps) AS average_rx_bps,AVG(tx_bps) AS average_tx_bps,MAX(rx_bps) AS peak_rx_bps,MAX(tx_bps) AS peak_tx_bps, "+
   "MIN(source_timestamp) AS first_sample,MAX(source_timestamp) AS last_sample "+
   "FROM network_traffic_samples WHERE router_id=? AND interface_name=? AND "+
   "datetime(source_timestamp)>=datetime(?,'-6 hours') AND datetime(source_timestamp)<datetime(?,'+1 day','-6 hours') "+
   "GROUP BY period ORDER BY period LIMIT 366").bind(routerId,selectedInterface,from,to).all<Sample>();
  samples=(result.results||[]).map(r=>({...r,samples:Number(r.samples),average_rx_bps:Number(r.average_rx_bps),average_tx_bps:Number(r.average_tx_bps),peak_rx_bps:Number(r.peak_rx_bps),peak_tx_bps:Number(r.peak_tx_bps)}));
 }
 const exportAllowed=hasPermission(session,"btrc.traffic_graph.export");
 const format=url.searchParams.get("format");
 if(format==="csv"||format==="pdf"){
  if(!exportAllowed)throw new Response("BTRC graph export permission required",{status:403});
  if(!routerId||!selectedInterface||!samples.length)throw new Response("No recorded traffic samples to export",{status:404});
  const header=["Period (Asia/Dhaka)","Router","Interface","Sample count","Average RX Mbps","Average TX Mbps","Peak RX Mbps","Peak TX Mbps","First Sample (UTC)","Last Sample (UTC)"];
  const routerName=allRouters.find(r=>r.id===routerId)?.name||"";
  const cells=samples.map(r=>[r.period,routerName,selectedInterface,r.samples,rate(r.average_rx_bps),rate(r.average_tx_bps),rate(r.peak_rx_bps),rate(r.peak_tx_bps),r.first_sample,r.last_sample]);
  const response=format==="csv"?csvReport(header,cells,"BTRC-Traffic-"+from+"-"+to):await brandedPdfReport(env,header,cells,"BTRC-Traffic-"+from+"-"+to,"BTRC Traffic Graph Evidence",trafficPdfChart(samples));
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"btrc.traffic_graph.export","btrc","router",String(routerId),JSON.stringify({format,interface:selectedInterface,from,to,recorded_days:samples.length,source:"network_traffic_samples"})).run();
  return response;
 }
 return {routers:allRouters,routerId,interfaces,selectedInterface,from,to,samples,exportAllowed};
}
function BtrcTrafficChart({rows}:{rows:Sample[]}){
 const {t}=useUiLanguage();
 if(!rows.length)return <p style={{color:"var(--color-text-muted)",fontSize:13}}>{t("No actual traffic samples for this router/interface and date range. Nothing is estimated or filled in.")}</p>;
 const W=870,H=278,L=48,R=16,T=18,B=48,max=Math.max(1,...rows.flatMap(r=>[r.average_rx_bps,r.average_tx_bps]));
 const x=(i:number)=>rows.length===1?W/2:L+i*(W-L-R)/(rows.length-1);
 const y=(val:number)=>T+(1-val/max)*(H-T-B);
 const path=(k:"average_rx_bps"|"average_tx_bps")=>rows.map((r,i)=>(i?"L":"M")+x(i).toFixed(1)+","+y(r[k]).toFixed(1)).join(" ");
 return <div style={{width:"100%",overflowX:"auto"}}>
  <svg viewBox={"0 0 "+W+" "+H} role="img" aria-label={t("Read-only average network throughput by day")} style={{width:"100%",minWidth:330,height:"auto",display:"block"}}>
   {[0,1,2,3,4].map(i=><g key={i}><line x1={L} x2={W-R} y1={T+i*(H-T-B)/4} y2={T+i*(H-T-B)/4} stroke="var(--surface-border)"/><text x="0" y={T+4+i*(H-T-B)/4} fontSize={10} fill="var(--color-text-muted)">{rate(max*(1-i/4))}</text></g>)}
   <path d={path("average_rx_bps")} stroke="#0284c7" strokeWidth={3} fill="none"/>
   <path d={path("average_tx_bps")} stroke="#7c3aed" strokeWidth={3} fill="none"/>
   {rows.map((r,i)=><g key={r.period}><circle cx={x(i)} cy={y(r.average_rx_bps)} r={3} fill="#0284c7"><title>{r.period+" RX avg "+rate(r.average_rx_bps)+" Mbps"}</title></circle><circle cx={x(i)} cy={y(r.average_tx_bps)} r={3} fill="#7c3aed"><title>{r.period+" TX avg "+rate(r.average_tx_bps)+" Mbps"}</title></circle><text x={x(i)} y={H-15} textAnchor="middle" fill="var(--color-text-muted)" fontSize={9}>{rows.length<11||i%Math.ceil(rows.length/8)===0?r.period.slice(5):""}</text></g>)}
  </svg><p style={{fontSize:11,color:"var(--color-text-muted)"}}><span style={{color:"#0284c7"}}>● {t("RX daily average")}</span>　<span style={{color:"#7c3aed"}}>● {t("TX daily average")}</span> · {t("Mbps (mean of recorded samples)")}</p>
 </div>;
}
export default function BtrcTrafficGraph(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();
 const exportParams=(format:string)=>new URLSearchParams({router_id:String(d.routerId),interface:d.selectedInterface,from:d.from,to:d.to,format,report:"traffic"});
 return <main style={{maxWidth:1300,margin:"auto",padding:"20px 14px",display:"grid",gap:14,color:"var(--color-text-main)"}}>
  <header><small>{t("BTRC & Compliance")}</small><h1 style={{fontSize:24,margin:"7px 0"}}>{t("BTRC Network Traffic Graph")}</h1><p style={{fontSize:13,color:"var(--color-text-muted)",margin:0}}>{t("Only explicitly approved interface graphs · Read-only measured bandwidth evidence · Monthly DIS remains separate")}</p></header>
  <section style={panel}><form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,alignItems:"end"}}>
   <label style={{fontSize:12,fontWeight:700}}>{t("Router")}<select name="router_id" defaultValue={String(d.routerId||"")} onChange={e=>{const field=e.currentTarget.form?.elements.namedItem("interface");if(field&&"value" in field)field.value="";}} style={{...input,width:"100%"}}>{d.routers.length?d.routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>):<option value="">{t("No accessible routers")}</option>}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Interface")}<select name="interface" defaultValue={d.selectedInterface} style={{...input,width:"100%"}}>{d.interfaces.length?d.interfaces.map(p=><option key={p.name} value={p.name}>{p.name}</option>):<option value="">{t("No shared interface graphs")}</option>}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("From")}<input name="from" type="date" defaultValue={d.from} style={{...input,width:"100%"}}/></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("To")}<input name="to" type="date" defaultValue={d.to} style={{...input,width:"100%"}}/></label>
   <button style={{...input,background:"#174761",color:"#fff",cursor:"pointer",fontWeight:700}}>{t("Show Recorded Traffic")}</button>
  </form>
  <p style={{fontSize:11,color:"var(--color-text-muted)",marginBottom:0}}>{t("Max 1-year date range. Only Admin-approved shared interface graphs appear here. Branch/POP access is enforced; exports require separate permission and create audit entries.")}</p></section>
  <section style={panel}><div style={{display:"flex",gap:12,justifyContent:"space-between",flexWrap:"wrap",alignItems:"center"}}><h2 style={{fontSize:17,margin:0}}>{t("Daily Throughput Evidence")}</h2>{d.exportAllowed&&d.samples.length>0?<div style={{display:"flex",gap:12}}><a href={"/reports/btrc-export?"+exportParams("csv")}>{t("Download CSV")}</a><a href={"/reports/btrc-export?"+exportParams("pdf")}>{t("Download PDF")}</a></div>:null}</div><p style={{fontSize:12,color:"var(--color-text-muted)"}}>{d.samples.reduce((sum,r)=>sum+r.samples,0).toLocaleString()} {t("actual sampled records")} · {d.samples.length} {t("days with samples")}</p><BtrcTrafficChart rows={d.samples}/></section>
  <section style={panel}><h2 style={{fontSize:17,marginTop:0}}>{t("Daily Evidence Table")}</h2>{d.samples.length?<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:660}}><thead><tr>{["Date (BDT)","Samples","Avg RX Mbps","Avg TX Mbps","Peak RX Mbps","Peak TX Mbps"].map(x=><th key={x} style={{padding:8,textAlign:"left",background:"var(--bg-surface)"}}>{t(x)}</th>)}</tr></thead><tbody>{d.samples.map(r=><tr key={r.period}>{[r.period,r.samples,rate(r.average_rx_bps),rate(r.average_tx_bps),rate(r.peak_rx_bps),rate(r.peak_tx_bps)].map((x,i)=><td key={i} style={{padding:8,borderBottom:"1px solid var(--surface-border)"}}>{x}</td>)}</tr>)}</tbody></table></div>:<p style={{color:"var(--color-text-muted)",fontSize:12}}>{t("No recorded rows.")}</p>}</section>
  <footer style={{fontSize:12,color:"var(--color-text-muted)"}}>{t("Scope: observed router-interface traffic samples only. A daily average or peak is not a complete utilisation or customer consumption total. Missing samples are not zero usage. The BTRC Monthly DIS Report remains the separate regulatory submission source; verify the regulator\u0027s latest prescribed format before submission.")}</footer>
 </main>;
}
