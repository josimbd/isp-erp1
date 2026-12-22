import {useUiLanguage} from "../lib/use-ui-language";
import {liveState, failure, report} from "../../src/core/eventBus";
import {useEffect,useId,useRef,useState} from "react";
import {observationTime,rateLabel,sparklinePath,trafficSeries,validRouterLiveData,type RouterLiveData,type RouterPingReading,type RouterTrafficReading} from "../lib/router-workspace-display";
import {RouterObservationAge,useRouterDisplayTime} from "./RouterObservationAge";
import {LivePreviewError,previewJson,startRouterLivePreview,validPreviewInterfaces,type PreviewInterface} from "../lib/router-live-preview";

type Props={id:number;interval:number|null;ping?:boolean;graph?:boolean;scope?:unknown;onReadings?:(id:number,data:RouterLiveData|null)=>void};
export function RouterLiveReadings({id,interval,ping=true,graph=true,scope,onReadings}:Props){
  const [state,setState]=useState<{id:number;scope:unknown;data:RouterLiveData|null;failed:boolean}|null>(null);
  const callback=useRef(onReadings);callback.current=onReadings;
  const access=useRef({id,scope,ping,graph,epoch:0});
  if(access.current.id!==id||access.current.scope!==scope||access.current.ping!==ping||access.current.graph!==graph)access.current={id,scope,ping,graph,epoch:access.current.epoch+1};
  // Refresh persisted observations; the one-second clock below is display-only.
  // A slower saved interval remains slower, with no overlapping read requests.
  const refreshSeconds=Math.max(10,interval??30);
  useEffect(()=>{
    if(!ping&&!graph)return;
    const controller=new AbortController(),epoch=access.current.epoch;let timer:ReturnType<typeof setTimeout>;
    const current=()=>!controller.signal.aborted&&access.current.epoch===epoch;
    const live=liveState<never,RouterLiveData|null>();
    live.on("ROUTER_LIVE_METRICS","UI_PORTAL", ({readings})=>{
      if(current()){setState({id,scope,data:readings,failed:!readings});callback.current?.(id,readings);}
    });
    callback.current?.(id,null);
    async function read(){
      if(document.visibilityState==="hidden"){timer=setTimeout(read,refreshSeconds*1000);return;}
      try{
        const response=await fetch("/api/mikrotik/workspace?tab=routers&readings=1&router_id="+id,{signal:controller.signal,credentials:"same-origin",cache:"no-store"});
        if(!response.ok)throw Error("Router readings unavailable.");
        const value:unknown=await response.json();
        if(!validRouterLiveData(value))throw Error("Invalid router readings.");
        const data:RouterLiveData={...(ping&&value.pings!==undefined?{pings:value.pings}:{}),...(graph&&"traffic" in value?{traffic:value.traffic}:{}),...(graph&&value.history?{history:value.history}:{})};
        if(current())await live.metrics(id,data);
      }catch{if(current()){report(failure("MIKROTIK_API"));await live.metrics(id,null);}}
      finally{if(current())timer=setTimeout(read,refreshSeconds*1000);}
    }
    void read();return()=>{controller.abort();clearTimeout(timer);};
  },[id,interval,refreshSeconds,ping,graph,scope]);
  if(!ping&&!graph)return null;
  const current=state?.id===id&&state.scope===scope?state:null;
  return <RouterTrafficPreview id={id} scope={scope} data={current?.data??null} failed={current?.failed??false} ping={ping} graph={graph}/>;
}

type PreviewState={id:number;scope:unknown;phase:"loading"|"ready"|"sampling"|"complete"|"error";interfaces:PreviewInterface[];selected:string;
  samples:RouterTrafficReading[];transport:string|null;truncated:boolean;message:string;error:string};
/** Shared by All Devices and the MikroTik workspace. Opening the control reads
 * interface names once; only an explicit Start creates the bounded live run. */
export function RouterTrafficPreview({id,scope,data,failed=false,ping=true,graph=true}:{id:number;scope?:unknown;data:RouterLiveData|null;failed?:boolean;ping?:boolean;graph?:boolean}){
  const {t}=useUiLanguage();
  const allowed=graph&&(!data||Object.hasOwn(data,"traffic")||Object.hasOwn(data,"history"));
  const [view,setView]=useState<PreviewState|null>(null),[denied,setDenied]=useState<{id:number;scope:unknown}|null>(null);
  const access=useRef({id,scope,allowed,epoch:0,active:true}),request=useRef<AbortController|null>(null),stop=useRef<((message?:string)=>void)|null>(null);
  if(access.current.id!==id||access.current.scope!==scope||access.current.allowed!==allowed)access.current={id,scope,allowed,epoch:access.current.epoch+1,active:access.current.active};
  const current=view?.id===id&&view.scope===scope?view:null,blocked=denied?.id===id&&denied.scope===scope;
  const live=(epoch:number)=>access.current.active&&access.current.allowed&&access.current.epoch===epoch;
  function cancel(){access.current.epoch++;request.current?.abort();request.current=null;stop.current?.();stop.current=null;}
  useEffect(()=>{
    access.current.active=true;setView(null);setDenied(null);
    const pause=()=>{if(document.visibilityState!=="visible"){cancel();if(access.current.active)setView(previous=>previous?{...previous,phase:"complete",message:"Paused while this page is hidden.",error:""}:previous);}};
    document.addEventListener("visibilitychange",pause);
    return()=>{access.current.active=false;cancel();document.removeEventListener("visibilitychange",pause);};
  },[id,scope,allowed]);
  async function open(){
    if(!access.current.allowed||blocked||request.current||current?.phase==="loading"||document.visibilityState!=="visible")return;
    cancel();const epoch=access.current.epoch,controller=new AbortController();request.current=controller;
    const empty:PreviewState={id,scope,phase:"loading",interfaces:[],selected:"",samples:[],transport:null,truncated:false,message:"",error:""};setView(empty);
    try{
      const value=await previewJson(await fetch("/api/mikrotik/workspace?tab=routers&router_id="+id+"&live_traffic=interfaces",{signal:controller.signal,credentials:"same-origin",cache:"no-store"}));
      if(!live(epoch)||controller.signal.aborted)return;
      if(!validPreviewInterfaces(value,id))throw new LivePreviewError("The router returned an invalid interface list.");
      setView({...empty,phase:"ready",interfaces:value.interfaces,transport:value.transport,truncated:value.truncated});
    }catch(error){
      if(!live(epoch)||controller.signal.aborted)return;
      if(error instanceof LivePreviewError&&error.accessChanged){setDenied({id,scope});setView(null);}
      else setView({...empty,phase:"error",error:error instanceof LivePreviewError?error.message:"Interfaces could not be read. Check the selected connection."});
    }finally{if(request.current===controller)request.current=null;}
  }
  function start(){
    if(!current||!access.current.allowed||blocked||stop.current||document.visibilityState!=="visible"||!current.interfaces.some(row=>row.name===current.selected&&row.running))return;
    cancel();const epoch=access.current.epoch;setView({...current,phase:"sampling",samples:[],message:"",error:""});
    stop.current=startRouterLivePreview({routerId:id,interfaceName:current.selected,onSample:value=>{
      if(live(epoch))setView(previous=>previous?.id===id&&previous.scope===scope?{...previous,transport:value.transport,samples:[...previous.samples,value.traffic].slice(-30)}:previous);
    },onEnd:(message,error)=>{
      if(!live(epoch))return;stop.current=null;
      if(error?.accessChanged){setDenied({id,scope});setView(null);return;}
      setView(previous=>previous?.id===id&&previous.scope===scope?{...previous,phase:error?"error":"complete",message,error:error?.message??""}:previous);
    }},{now:Date.now,request:fetch,visible:()=>document.visibilityState==="visible",schedule:setTimeout,cancel:clearTimeout});
  }
  const showGraph=allowed&&!blocked,preview=!!current&&(current.phase==="sampling"||current.samples.length>0);
  const readings=preview?{...data,traffic:current.samples.at(-1)??null,history:current.samples}:data;
  const showPing=ping&&(!data||Object.hasOwn(data,"pings"));
  if(!showGraph&&!showPing)return null;
  return <div className="router-preview-container">
    {showGraph&&<div className="router-preview-control" data-menu-key="network.router.live-preview">
      {!current?<button type="button" name={"router_live_open_"+id} onClick={()=>void open()}>{t("Live 1s preview")}</button>:<>
        <div className="router-preview-title"><strong>{t("Live interface preview")}</strong><button type="button" name={"router_live_close_"+id} onClick={()=>{cancel();setView(null);}}>{t("Close")}</button></div>
        <p className="router-preview-help">{t("One selected interface for 30 seconds. Target interval: 1s; slower connections take longer.")}</p>
        {current.phase==="loading"?<p role="status">{t("Loading router interfaces…")}</p>:<>
          <label className="router-preview-interface">{t("Interface")}<select name={"router_live_interface_"+id} value={current.selected} disabled={current.phase==="sampling"} onChange={event=>{cancel();setView({...current,phase:"ready",selected:event.target.value,samples:[],message:"",error:""});}}>
            <option value="">{t("Select interface")}</option>{current.interfaces.map(row=><option key={row.name} value={row.name} disabled={!row.running}>{row.name}{row.running?"":" · "+t("down")}</option>)}
          </select></label>
          {current.truncated&&<p className="router-preview-help">{t("Showing the first 256 configured interfaces.")}</p>}
          {!current.interfaces.length&&!current.error&&<p role="status">{t("No configured interfaces were returned.")}</p>}
          <div className="router-preview-actions">{current.phase==="sampling"?<button type="button" name={"router_live_stop_"+id} onClick={()=>stop.current?.()}>{t("Stop live preview")}</button>:<button type="button" name={"router_live_start_"+id} disabled={!current.interfaces.some(row=>row.name===current.selected&&row.running)} onClick={start}>{t("Start live preview")}</button>}
            {current.phase!=="sampling"&&<button type="button" name={"router_live_reload_"+id} onClick={()=>void open()}>{t("Reload interfaces")}</button>}</div>
        </>}
        {current.phase==="sampling"&&<p className="router-preview-help">{t("Sampling Router #")}{id} · {current.samples.length} {t("measured samples")}</p>}
        {current.message&&<p role="status" className="router-preview-help">{t(current.message)}</p>}
        {current.error&&<p role="alert" className="router-preview-error">{t(current.error)}</p>}
      </>}
    </div>}
    <RouterTelemetryPanel data={readings} failed={failed} ping={showPing} graph={showGraph} trafficLabel={preview?t("Traffic")+" · "+current.selected:undefined}/>
  </div>;
}

function PingReading({reading}:{reading:RouterPingReading}){
  const {t}=useUiLanguage();
  const available=reading.latency_ms!==null,loss=reading.packet_loss;
  const status=loss!==null&&loss>=100?"error":loss!==null&&loss>0?"warning":available?"success":"unknown";
  return <li data-health={status} title={(reading.target_label||reading.target_key)+" · "+t(reading.status)+(loss===null?"":" · "+loss+"% "+t("packet loss"))}>
    <span>{reading.target_label||reading.target_key}</span><strong>{available?reading.latency_ms!.toLocaleString(undefined,{maximumFractionDigits:2})+" ms":"—"}</strong>
    {loss!==null&&loss>0&&<small>{loss}{t("% loss")}</small>}
  </li>;
}

export function RouterTelemetryPanel({data,failed=false,ping=true,graph=true,trafficLabel}:{data:RouterLiveData|null;failed?:boolean;ping?:boolean;graph?:boolean;trafficLabel?:string}){
  const {t}=useUiLanguage();
  const [kpi,setKpi]=useState<"both"|"rx"|"tx">("both"),gradient=useId().replaceAll(":",""),now=useRouterDisplayTime();
  ping=ping&&(!data||Object.hasOwn(data,"pings"));graph=graph&&(!data||Object.hasOwn(data,"traffic")||Object.hasOwn(data,"history"));
  const traffic=graph?data?.traffic:null,stamp=observationTime(traffic?.observed_at),stale=stamp!==null&&now!==null&&now-stamp>180_000;
  const history=graph&&data?trafficSeries(data):[],max=Math.max(0,...history.flatMap(row=>kpi==="rx"?[row.rx_bps]:kpi==="tx"?[row.tx_bps]:[row.rx_bps,row.tx_bps]));
  const paths=(["rx","tx"] as const).filter(key=>kpi==="both"||kpi===key).map(key=>({key,path:sparklinePath(history,key==="rx"?"rx_bps":"tx_bps",max)}));
  if(!ping&&!graph)return null;
  return <section className="router-live-panel" aria-label={t("Live router readings")} data-menu-key="network.router.live-readings">
    {graph&&<><div className="router-live-heading"><h4>{trafficLabel??t("Traffic")}</h4><label className="router-kpi-select"><span className="router-sr-only">{t("Traffic KPI")}</span><select name="router_traffic_kpi" aria-label={t("Traffic KPI")} value={kpi} onChange={event=>setKpi(event.target.value as typeof kpi)}><option value="both">{t("Rx + Tx")}</option><option value="rx">{t("Rx only")}</option><option value="tx">{t("Tx only")}</option></select></label></div>
      <div className="router-rate-grid" data-stale={stale}>
        {(kpi==="both"||kpi==="rx")&&<div data-direction="rx"><span>{t("↓ Receive")}</span><strong>{rateLabel(traffic?.rx_bps)}</strong></div>}
        {(kpi==="both"||kpi==="tx")&&<div data-direction="tx"><span>{t("↑ Transmit")}</span><strong>{rateLabel(traffic?.tx_bps)}</strong></div>}
      </div>
      {history.length>1?<svg className="router-traffic-sparkline" viewBox="0 0 320 82" role="img" aria-label={t(kpi==="both"?"Measured receive and transmit traffic from {count} observations":kpi==="rx"?"Measured receive traffic from {count} observations":"Measured transmit traffic from {count} observations").replace("{count}",String(history.length))} preserveAspectRatio="none">
        <defs>{paths.map(({key})=><linearGradient key={key} id={gradient+key} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={key==="rx"?"var(--erp-primary,#0088cc)":"var(--erp-accent,#7a2382)"} stopOpacity=".27"/><stop offset="100%" stopColor={key==="rx"?"var(--erp-primary,#0088cc)":"var(--erp-accent,#7a2382)"} stopOpacity=".02"/></linearGradient>)}</defs>
        <path d="M8,72 L312,72" className="router-chart-grid"/>{paths.map(({key,path})=><g key={key} data-series={key}><path d={path+" L312,72 L8,72 Z"} fill={"url(#"+gradient+key+")"}/><path d={path} className="router-chart-line" fill="none" stroke={key==="rx"?"var(--erp-primary,#0088cc)":"var(--erp-accent,#7a2382)"}/></g>)}
      </svg>:<div className="router-chart-empty">{failed?t("Traffic readings unavailable."):data?.traffic?t("Waiting for another measured sample."):data?t("Waiting for a recent traffic report."):t("Loading traffic readings…")}</div>}
      <div className="router-sample-meta"><span>{stale?t("Last measured sample"):stamp!==null?t("Measured sample"):t("Source timestamp unavailable")}</span>{stamp!==null&&<RouterObservationAge at={traffic?.observed_at}/>}</div>
    </>}
    {ping&&<div className="router-ping-readings" data-menu-key="network.router.ping-readings"><h4>{t("Ping & packet loss")}</h4>{data?.pings?.length?<ul>{data.pings.map(reading=><PingReading key={reading.target_key} reading={reading}/>)}</ul>:<p role="status">{failed?t("Ping readings unavailable."):data?t("No enabled ping targets reported."):t("Loading ping readings…")}</p>}</div>}
  </section>;
}

/** A summary of the same per-router reads. It makes no extra requests and
 * displays only targets returned by the authorized configured-target query. */
export function RouterPingSummary({routers}:{routers:{id:number;name:string;readings:RouterLiveData|null|undefined}[]}){
  const {t}=useUiLanguage();
  const targets=new Map<string,{label:string;values:number[];reported:number;loss:number|null;names:string[]}>();
  for(const router of routers)for(const ping of router.readings?.pings??[]){
    const target=targets.get(ping.target_key)??{label:ping.target_label||ping.target_key,values:[],reported:0,loss:null,names:[]};
    target.reported++;target.names.push(router.name);if(ping.latency_ms!==null)target.values.push(ping.latency_ms);if(ping.packet_loss!==null)target.loss=Math.max(target.loss??0,ping.packet_loss);
    targets.set(ping.target_key,target);
  }
  if(!targets.size)return null;
  return <section className="router-ping-summary" aria-label={t("Multi-target ping summary")} data-section-key="network.ping.summary"><div><span className="router-eyebrow">{t("Network pulse")}</span><h2>{t("Multi-target ping")}</h2><small>{t("From the routers in this view")}</small></div><ul>{[...targets].map(([key,target])=>{
    const low=Math.min(...target.values),high=Math.max(...target.values),format=(v:number)=>v.toLocaleString(undefined,{maximumFractionDigits:1});
    return <li key={key} data-health={target.loss===100?"error":(target.loss??0)>0?"warning":target.values.length?"success":"unknown"} title={target.names.join(", ")}><span>{target.label}</span><strong>{target.values.length?(low===high?format(low):format(low)+"–"+format(high))+" ms":"—"}</strong><small>{target.values.length}/{target.reported} {t("reporting")}{target.loss!==null&&target.loss>0?" · "+target.loss+"% "+t("max loss"):""}</small></li>;
  })}</ul></section>;
}
