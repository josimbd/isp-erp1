import type {BtrcTrafficDependencies,AuthEnv,StaffSession,Router,Sample} from "../../../app/lib/btrc-traffic-contract";
import {rate,trafficPdfChart} from "./traffic-format";
const dateRe=/^\d{4}-\d{2}-\d{2}$/;
const safeDate=(s:string)=>dateRe.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export function createBtrcTrafficReport({hasPermission,csvReport,brandedPdfReport}:BtrcTrafficDependencies){
 return async function readReport(env:AuthEnv,session:StaffSession,request:Request){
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
 };
}
