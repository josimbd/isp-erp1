import {transports} from "./mikrotik-workspace";

export type RouterPingReading={target_key:string;target_label:string|null;latency_ms:number|null;packet_loss:number|null;status:string;observed_at?:string|null};
export type RouterTrafficReading={rx_bps:number;tx_bps:number;observed_at?:string|null};
export type RouterLiveData={pings?:RouterPingReading[];traffic?:RouterTrafficReading|null;history?:RouterTrafficReading[]};
export type RouterActionResult={message:string;review_id?:string;outcome?:{ready:number;review:number;total:number;rows?:Array<{row:number;decision:string;issues?:string[]}>};count?:number;pppoe_count?:number;transport?:string;verifications?:{mode:string;status:string;latency_ms?:number|null;diagnostic?:string|null}[]};
export type RouterActionFeedback={tone:"success"|"error"|"info";title:string;detail?:string};

export function observationTime(value:string|null|undefined):number|null{
  if(typeof value!=="string"||!value)return null;
  const ms=Date.parse(value.includes("T")?value:value.replace(" ","T")+"Z");
  return Number.isFinite(ms)?ms:null;
}
export function observationAge(value:string|null|undefined,now:number|null):string{
  const at=observationTime(value);
  if(at===null||now===null)return "—";
  if(at>now)return "Timestamp ahead";
  const seconds=Math.floor((now-at)/1000),days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);
  return [days,hours,minutes,seconds%60].map(n=>String(n).padStart(2,"0")).join(".");
}
export function rateLabel(value:number|null|undefined):string{
  if(typeof value!=="number"||!Number.isFinite(value)||value<0)return "—";
  const unit=value>=1_000_000_000?1_000_000_000:value>=1_000_000?1_000_000:value>=1_000?1_000:1;
  return (value/unit).toLocaleString(undefined,{maximumFractionDigits:unit===1?0:2})+" "+(unit===1_000_000_000?"Gbps":unit===1_000_000?"Mbps":unit===1_000?"Kbps":"bps");
}
const measured=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)&&value>=0;
export function validRouterLiveData(value:unknown):value is RouterLiveData{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const data=value as RouterLiveData;
  const traffic=(row:RouterTrafficReading)=>!!row&&measured(row.rx_bps)&&measured(row.tx_bps)&&(row.observed_at==null||observationTime(row.observed_at)!==null);
  return (data.traffic===undefined||data.traffic===null||traffic(data.traffic))&&
    (data.history===undefined||Array.isArray(data.history)&&data.history.length<=120&&data.history.every(traffic))&&
    (data.pings===undefined||Array.isArray(data.pings)&&data.pings.length<=128&&data.pings.every(row=>row&&typeof row.target_key==="string"&&typeof row.status==="string"&&
      (row.target_label===null||typeof row.target_label==="string")&&(row.latency_ms===null||measured(row.latency_ms))&&
      (row.packet_loss===null||measured(row.packet_loss)&&row.packet_loss<=100)&&(row.observed_at==null||observationTime(row.observed_at)!==null)));
}
export function actionFeedback(op:string,result:RouterActionResult):RouterActionFeedback{
  const label=(key:string)=>transports[key as keyof typeof transports]??key;
  if(op==="test"||op==="probe"){
    const verified=result.verifications?.find(row=>row.status==="verified");
    if(verified)return {tone:"success",title:"Connected via "+label(verified.mode)+(measured(verified.latency_ms)?" • "+verified.latency_ms+" ms":""),detail:result.message};
    if(result.verifications?.some(row=>row.status==="failed"))return {tone:"error",title:"Connection test failed",detail:result.message};
    return {tone:"info",title:result.message||"No verified connection was returned."};
  }
  if(op==="sync"||op==="discover"){
    const count=typeof result.pppoe_count==="number"&&Number.isSafeInteger(result.pppoe_count)&&result.pppoe_count>=0?result.pppoe_count:null;
    return {tone:"success",title:count!==null?"Synced "+count.toLocaleString()+" PPPoE users":result.message,detail:count!==null?result.message:undefined};
  }
  return {tone:"success",title:result.message};
}

/** Every vertex is an actual, timestamped observation. The display never
 * interpolates missing samples or manufactures rates on its one-second clock. */
export function trafficSeries(data:RouterLiveData):RouterTrafficReading[]{
  const samples=data.history??(data.traffic?[data.traffic]:[]),byTime=new Map<number,RouterTrafficReading>();
  for(const sample of samples){const at=observationTime(sample.observed_at);if(at!==null&&measured(sample.rx_bps)&&measured(sample.tx_bps))byTime.set(at,sample);}
  return [...byTime.entries()].sort((a,b)=>a[0]-b[0]).slice(-60).map(([,sample])=>sample);
}
export function sparklinePath(samples:RouterTrafficReading[],key:"rx_bps"|"tx_bps",maximum:number):string{
  if(!samples.length)return "";
  const first=observationTime(samples[0].observed_at)!,last=observationTime(samples[samples.length-1].observed_at)!,range=last-first;
  return samples.map((sample,index)=>{
    const x=range?8+(observationTime(sample.observed_at)!-first)/range*304:160;
    const y=72-(maximum>0?sample[key]/maximum:0)*62;
    return (index?"L":"M")+x.toFixed(2)+","+y.toFixed(2);
  }).join(" ");
}
