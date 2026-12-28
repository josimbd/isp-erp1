import {useId} from "react";

export const referencePaths={
 card:"M3 5h18v14H3zM3 10h18M7 15h4",
 unknown:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9 9a3 3 0 1 1 4 2.83q-1 .4-1 2M12 17h.01",
 disabled:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M6 6l12 12",
 calendar:"M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01",
 person:"M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
 clients:"M15 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M17 5a3.5 3.5 0 0 1 0 7m1 3a4 4 0 0 1 3 4v2",
 online:"M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8 16a6 6 0 0 1 8 0m-4 4h.01",
 offline:"m3 3 18 18M2 8a16 16 0 0 1 4-2m4-1a16 16 0 0 1 12 3M5 12a11 11 0 0 1 6-2m5 1 3 1M8 16a6 6 0 0 1 8 0m-4 4h.01",
 invoice:"M5 3h14v18l-3-2-4 2-4-2-3 2V3Zm4 5h6m-6 4h6",
 paid:"M21 11v1a9 9 0 1 1-5.3-8.2M8 11l3 3 9-9",
 due:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0m-9-5v6m0 3h.01",
 clock:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0m-9-5v5l3 2",
 revenue:"M3 20h18M6 16v-5m5 5V7m5 9V4",
 stack:"m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
 network:"M9 2h6v5H9zM3 17h6v5H3zM15 17h6v5h-6zM12 7v5M6 17v-5h12v5",
 router:"M3 13h18v7H3zM6 13V5m12 8V3M7 17h.01m3 0h.01m5 0h3",
 server:"M3 3h18v7H3zM3 14h18v7H3zM6 6h.01m0 11h.01M10 7h7m-7 10h7",
 shield:"m12 2 8 4v6c0 5-5 8-8 10-3-2-8-5-8-10V6z",
 activity:"M2 12h5l3-8 4 16 3-8h5",search:"M16 16l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
};
export type RefIcon=keyof typeof referencePaths;
export function ReferenceIcon({name}:{name:RefIcon}){return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={referencePaths[name]}/></svg>}
export function MetricTile({icon,label,value,tone="blue"}:{icon:RefIcon;label:string;value:string|number;tone?:string}){return <div className={"ref-metric ref-tone-"+tone}><span className="ref-metric-icon"><ReferenceIcon name={icon}/></span><div><strong>{value}</strong><small>{label}</small></div></div>}
type Sample={router_id?:number|string;interface_name?:string;rx_bps?:number;tx_bps?:number;source_timestamp?:string};
export function TrafficArea({samples,title,empty,rxLabel,txLabel}:{samples:Sample[];title:string;empty:string;rxLabel:string;txLabel:string}){
 const uid=useId().replace(/[^a-z0-9]/gi,"");const groups=new Map<string,Map<number,[number,number]>>();
 for(const s of samples){const raw=s.source_timestamp??"";const at=Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)?raw.replace(" ","T")+"Z":raw);if(!Number.isFinite(at)||s.rx_bps==null||s.tx_bps==null||!Number.isFinite(s.rx_bps)||!Number.isFinite(s.tx_bps)||s.rx_bps<0||s.tx_bps<0||String(s.interface_name).toLowerCase()!=="aggregate")continue;
 const key=String(s.router_id??"");if(!groups.has(key))groups.set(key,new Map());groups.get(key)!.set(at,[s.rx_bps,s.tx_bps]);}
 const series=Array.from(groups,([id,points])=>({id,pts:Array.from(points).sort((a,b)=>a[0]-b[0]).slice(-30)})).filter(g=>g.pts.length>=2).sort((a,b)=>b.pts.at(-1)![0]-a.pts.at(-1)![0])[0];
 if(!series)return <section className="ref-chart"><h3><ReferenceIcon name="activity"/>{title}</h3><p>{empty}</p></section>;
 const {id,pts}=series,t0=pts[0][0],t1=pts.at(-1)![0],max=Math.max(1,...pts.flatMap(x=>x[1]));const coordinates=(n:0|1)=>pts.map(([time,p])=>((time-t0)*300/(t1-t0)).toFixed(1)+","+(80-75*p[n]/max).toFixed(1)).join(" ");
 const rate=(v:number)=>v>=1e9?(v/1e9).toFixed(2)+" Gbps":(v/1e6).toFixed(2)+" Mbps",latest=pts.at(-1)![1],clock=(v:number)=>new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",hour:"2-digit",minute:"2-digit"}).format(v);
 return <section className="ref-chart"><header><h3><ReferenceIcon name="activity"/>{title}</h3><small>#{id} · {clock(t1)}</small></header><div className="ref-chart-inner"><dl><div><dt>↓ {rxLabel}</dt><dd>{rate(latest[0])}</dd></div><div><dt>↑ {txLabel}</dt><dd>{rate(latest[1])}</dd></div></dl><div><svg role="img" aria-label={title+" · "+clock(t0)+"–"+clock(t1)} viewBox="0 0 300 82" preserveAspectRatio="none"><defs>{["#0088cc","#7a2382"].map((c,i)=><linearGradient key={c} id={uid+i} x2="0" y2="1"><stop stopColor={c} stopOpacity=".45"/><stop offset="1" stopColor={c} stopOpacity=".05"/></linearGradient>)}</defs>{[0,20,40,60,80].map(y=><path key={y} d={"M0 "+y+"H300"} stroke="#dde5ee" strokeWidth=".7"/>)}{([0,1] as const).map((n)=><g key={n}><polygon points={"0,80 "+coordinates(n)+" 300,80"} fill={"url(#"+uid+n+")"}/><polyline fill="none" points={coordinates(n)} stroke={n?"var(--color-accent)":"var(--color-primary)"} strokeWidth="2" vectorEffect="non-scaling-stroke"/></g>)}</svg><div className="ref-axis"><time>{clock(t0)}</time><time>{clock(t1)}</time></div></div></div></section>;
}
