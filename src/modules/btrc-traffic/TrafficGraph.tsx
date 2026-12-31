import type {Sample,BtrcTrafficViewProps} from "../../../app/lib/btrc-traffic-contract";
import {rate} from "./traffic-format";
const panel:React.CSSProperties={minWidth:0,background:"var(--bg-surface)",border:"1px solid var(--surface-border)",borderRadius:12,padding:15};
const input:React.CSSProperties={padding:"9px 10px",border:"1px solid var(--surface-border)",borderRadius:8,background:"var(--bg-surface)",color:"var(--color-text-main)",maxWidth:"100%",minWidth:0};
function BtrcTrafficChart({rows,t}:{rows:Sample[];t:BtrcTrafficViewProps["t"]}){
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
export default function BtrcTrafficGraph({data:d,t}:BtrcTrafficViewProps){
 const exportParams=(format:string)=>new URLSearchParams({router_id:String(d.routerId),interface:d.selectedInterface,from:d.from,to:d.to,format,report:"traffic"});
 return <main style={{maxWidth:1300,minWidth:0,margin:"auto",padding:"20px 14px",display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:14,color:"var(--color-text-main)"}}>
  <header><small>{t("BTRC & Compliance")}</small><h1 style={{fontSize:24,margin:"7px 0"}}>{t("BTRC Network Traffic Graph")}</h1><p style={{fontSize:13,color:"var(--color-text-muted)",margin:0}}>{t("Only explicitly approved interface graphs · Read-only measured bandwidth evidence · Monthly DIS remains separate")}</p></header>
  <section style={panel}><form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,alignItems:"end"}}>
   <label style={{fontSize:12,fontWeight:700}}>{t("Router")}<select name="router_id" defaultValue={String(d.routerId||"")} onChange={e=>{const field=e.currentTarget.form?.elements.namedItem("interface");if(field&&"value" in field)field.value="";}} style={{...input,width:"100%"}}>{d.routers.length?d.routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>):<option value="">{t("No accessible routers")}</option>}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Interface")}<select name="interface" defaultValue={d.selectedInterface} style={{...input,width:"100%"}}>{d.interfaces.length?d.interfaces.map(p=><option key={p.name} value={p.name}>{p.name}</option>):<option value="">{t("No shared interface graphs")}</option>}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("From")}<input name="from" type="date" defaultValue={d.from} style={{...input,width:"100%"}}/></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("To")}<input name="to" type="date" defaultValue={d.to} style={{...input,width:"100%"}}/></label>
   <button style={{...input,background:"#174761",color:"#fff",cursor:"pointer",fontWeight:700}}>{t("Show Recorded Traffic")}</button>
  </form>
  <p style={{fontSize:11,color:"var(--color-text-muted)",marginBottom:0}}>{t("Max 1-year date range. Only Admin-approved shared interface graphs appear here. Branch/POP access is enforced; exports require separate permission and create audit entries.")}</p></section>
  <section style={panel}><div style={{display:"flex",gap:12,justifyContent:"space-between",flexWrap:"wrap",alignItems:"center"}}><h2 style={{fontSize:17,margin:0}}>{t("Daily Throughput Evidence")}</h2>{d.exportAllowed&&d.samples.length>0?<div style={{display:"flex",gap:12}}><a href={"/reports/btrc-export?"+exportParams("csv")}>{t("Download CSV")}</a><a href={"/reports/btrc-export?"+exportParams("pdf")}>{t("Download PDF")}</a></div>:null}</div><p style={{fontSize:12,color:"var(--color-text-muted)"}}>{d.samples.reduce((sum,r)=>sum+r.samples,0).toLocaleString()} {t("actual sampled records")} · {d.samples.length} {t("days with samples")}</p><BtrcTrafficChart rows={d.samples} t={t}/></section>
  <section style={panel}><h2 style={{fontSize:17,marginTop:0}}>{t("Daily Evidence Table")}</h2>{d.samples.length?<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:660}}><thead><tr>{["Date (BDT)","Samples","Avg RX Mbps","Avg TX Mbps","Peak RX Mbps","Peak TX Mbps"].map(x=><th key={x} style={{padding:8,textAlign:"left",background:"var(--bg-surface)"}}>{t(x)}</th>)}</tr></thead><tbody>{d.samples.map(r=><tr key={r.period}>{[r.period,r.samples,rate(r.average_rx_bps),rate(r.average_tx_bps),rate(r.peak_rx_bps),rate(r.peak_tx_bps)].map((x,i)=><td key={i} style={{padding:8,borderBottom:"1px solid var(--surface-border)"}}>{x}</td>)}</tr>)}</tbody></table></div>:<p style={{color:"var(--color-text-muted)",fontSize:12}}>{t("No recorded rows.")}</p>}</section>
  <footer style={{fontSize:12,color:"var(--color-text-muted)"}}>{t("Scope: observed router-interface traffic samples only. A daily average or peak is not a complete utilisation or customer consumption total. Missing samples are not zero usage. The BTRC Monthly DIS Report remains the separate regulatory submission source; verify the regulator\u0027s latest prescribed format before submission.")}</footer>
 </main>;
}
