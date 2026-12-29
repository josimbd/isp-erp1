import {useId} from "react";

type Month={month:string;collected:number;due:number};
type Translate=(key:string)=>string;
export function SplitMeter({values}:{values:number[]}){
  const total=values.reduce((sum,n)=>sum+Math.max(0,n),0);
  return <span aria-hidden="true" className="kpi-meter">{total>0&&values.map((n,index)=>
    <i key={index} style={{width:Math.max(0,n)/total*100+"%"}}/>)}</span>;
}

// Horizontal tangents keep each segment inside its two recorded values.
export function Trend({values,center=false}:{values:number[];center?:boolean}){
  const id=useId().replace(/[^a-z0-9]/gi,"");
  if(values.length<2||!values.every(Number.isFinite))return null;
  const max=center?100:Math.max(1,...values);
  const dx=100/(center?values.length:values.length-1);
  const points=values.map((n,i)=>({x:dx*(i+(center ? .5 : 0)),y:98-n/max*94}));
  let d="M"+points[0].x+" "+points[0].y;
  for(let i=1;i<points.length;i++){
    const p=points[i-1],q=points[i],x=(p.x+q.x)/2;
    d+=" C"+x+" "+p.y+" "+x+" "+q.y+" "+q.x+" "+q.y;
  }
  const end=points[points.length-1];
  return <svg aria-hidden="true" className="kpi-trend" viewBox="0 0 100 100" preserveAspectRatio="none">
    <defs>
      <linearGradient id={id+"line"}><stop stopColor="var(--ws-sky)"/><stop offset="1" stopColor="var(--ws-violet)"/></linearGradient>
      <linearGradient id={id+"area"} x2="0" y2="1"><stop stopColor="var(--ws-violet)" stopOpacity=".23"/><stop offset="1" stopColor="var(--ws-sky)" stopOpacity=".015"/></linearGradient>
    </defs>
    <path d={d+" V100 H"+points[0].x+" Z"} fill={'url(#'+id+'area)'}/>
    <path d={d} stroke={'url(#'+id+'line)'} vectorEffect="non-scaling-stroke" strokeWidth="1.9" fill="none"/>
    {!center&&<path d={'M'+end.x+' '+end.y+'h.01'} stroke="var(--ws-violet)" strokeLinecap="round" strokeWidth="4" vectorEffect="non-scaling-stroke"/>}
  </svg>;
}

export function CollectionsChart({months,peak,bn,tr,money,short}:{months:Month[];peak:number;bn:boolean;tr:Translate;money:(value:number)=>string;short:(value:number)=>string}){
  const date=new Intl.DateTimeFormat(bn?"bn-BD":"en-GB",{month:"short",year:"2-digit",timeZone:"UTC"});
  return <div className="month-chart">
    <div className="month-legend"><span>{tr("Collected")}</span><span>{tr("Due")}</span></div>
    <div className="month-plot">
      <div className="month-scale" aria-hidden="true">{[1,.75,.5,.25,0].map(f=><span key={f}>{short(f*peak)}</span>)}</div>
      <div className="month-data" style={{"--month-count":months.length} as React.CSSProperties}>
        <Trend center values={months.map(m=>100*m.collected/peak)}/>
        {months.map(m=><div key={m.month} tabIndex={0} className="month-column" role="group"
          aria-label={m.month+" · "+tr("Collected")+" "+money(m.collected)+" · "+tr("Due")+" "+money(m.due)}>
          <i style={{height:100*m.collected/peak+"%"}}/><i style={{height:100*m.due/peak+"%"}}/>
          <span>{date.format(new Date(m.month+"-01T00:00:00Z"))}</span>
          <div role="tooltip"><strong>{m.month}</strong><span>{tr("Collected")} {money(m.collected)}</span><span>{tr("Due")} {money(m.due)}</span></div>
        </div>)}
      </div>
    </div>
  </div>;
}

type Device={id:number;name:string;type?:string;device_type?:string;status?:string;last_seen_at?:string};
type Sample={router_id:number;interface_name?:string;rx_bps:number;tx_bps:number;received_at:string;source_timestamp:string};
type Snapshot={router_id:number;uptime?:string;received_at:string};
type Observations={devices?:Device[];trafficSamples?:Sample[];telemetry?:Snapshot[]};
export function dashboardDevices(data:Observations|null,routers:Device[],fresh:(r:Device)=>boolean,stale:(s:Snapshot|Sample)=>boolean,format:(n:number)=>string,withOlt:boolean){
  if(!data)return [];
  const traffic=new Map<number,Sample[]>();
  const latest=new Map<number,Snapshot>();
  for(const row of data.telemetry??[]){
    if(!row.uptime||stale(row))continue;
    const id=Number(row.router_id);
    if(!latest.has(id)||row.received_at>latest.get(id)!.received_at)latest.set(id,row);
  }
  for(const sample of data.trafficSamples??[]){
    if(!sample.source_timestamp||!Number.isFinite(sample.rx_bps)||!Number.isFinite(sample.tx_bps)||sample.rx_bps<0||sample.tx_bps<0)continue;
    const id=Number(sample.router_id);
    if(!traffic.has(id))traffic.set(id,[]);
    traffic.get(id)!.push(sample);
  }
  const rows=routers.filter(r=>r.id&&r.name).map(r=>{
    const ordered=(traffic.get(Number(r.id))||[]).sort((a,b)=>b.source_timestamp.localeCompare(a.source_timestamp));
    const active=fresh(r),first=ordered[0];
    // Never join samples from unrelated interfaces, or plot fabricated OLT history.
    const values=first&&active&&!stale(first)?ordered.filter(s=>s.interface_name===first.interface_name)
      .slice(0,24).reverse().map(s=>s.rx_bps+s.tx_bps):[];
    return {id:"router-"+r.id,name:r.name,kind:"Router",state:active?"live":"stale",
      uptime:active?latest.get(Number(r.id))?.uptime:undefined,values,rate:values.length?format(values[values.length-1]):null,port:first?.interface_name};
  });
  if(withOlt)for(const device of data.devices??[]){
    if((device.device_type||device.type||"").toLowerCase()!=="olt")continue;
    const status=device.status?.toLowerCase();
    rows.push({id:"olt-"+device.id,name:device.name,kind:"OLT",state:status==="online"||status==="offline"?status:"unknown",
      uptime:undefined,values:[],rate:null,port:undefined});
  }
  return rows;
}

export function DeviceTable({rows,bn}:{rows:ReturnType<typeof dashboardDevices>;bn:boolean}){
  const label:Record<string,string>=bn?{live:"লাইভ",stale:"পুরোনো",online:"অনলাইন",offline:"অফলাইন",unknown:"অজানা"}:
    {live:"Live",stale:"Stale",online:"Online",offline:"Offline",unknown:"Unknown"};
  return <div className="device-scroll"><table className="device-readings">
    <thead><tr><th>{bn?"ডিভাইস":"Device"}</th><th>{bn?"অবস্থা":"Status"}</th><th>{bn?"ব্যান্ডউইথ":"Bandwidth"}</th><th>{bn?"আপটাইম":"Uptime"}</th></tr></thead>
    <tbody>{rows.map(r=><tr key={r.id}>
      <td><strong>{r.name}</strong><small>{r.kind}{r.port&&" · "+r.port}</small></td>
      <td><span data-device-state={r.state} title={r.kind==="OLT"?(bn?"সর্বশেষ সংরক্ষিত অবস্থা":"Last recorded status"):undefined}>{label[r.state]}</span></td>
      <td><div><Trend values={r.values}/>{r.rate??"—"}</div></td><td>{r.uptime||"—"}</td>
    </tr>)}</tbody>
  </table></div>;
}
