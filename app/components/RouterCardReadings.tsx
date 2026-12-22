import {useUiLanguage} from "../lib/use-ui-language";
import type {RouterCardData} from "../lib/router-card";
import {useEffect,useState,type ReactNode} from "react";
import {RouterObservationAge} from "./RouterObservationAge";

export function RouterCardReadings({data,modes,interval,routerId,renderHeader,layout="stack",telemetry}:{data:RouterCardData;modes:{key:string;label:string}[];interval?:number|null;routerId?:number;renderHeader?:(current:RouterCardData)=>ReactNode;layout?:"stack"|"wide";telemetry?:ReactNode}){
  const {t}=useUiLanguage();
  const [live,setLive]=useState<{seed:RouterCardData;routerId:number;data:RouterCardData}|null>(null);
  const current=live?.seed===data&&live.routerId===routerId?live.data:data;
  // Re-read authorized ERP observations even when a legacy collection policy
  // has no interval. This never schedules a router poll or changes its policy.
  const refreshSeconds=interval??30;
  useEffect(()=>{
    if(!routerId||!Number.isSafeInteger(refreshSeconds)||refreshSeconds<1)return;
    const controller=new AbortController();let stopped=false,timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{
      try{
        const response=await fetch("/api/mikrotik/workspace?tab=routers&card=1&router_id="+routerId,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(!response.ok)throw Error("Router card unavailable.");
        const next=await response.json() as RouterCardData;
        if(!next||typeof next!=="object"||!next.states||!next.metrics||(next.online!==null&&typeof next.online!=="boolean")||
          !Object.values(next.states).every(value=>["Active","Standby","Offline"].includes(value))||
          !Object.values(next.metrics).every(value=>value===null||typeof value==="string"||typeof value==="number")||
          next.counts!==null&&(!next.counts||!["total","online","offline","disabled"].every(key=>{
            const value=next.counts![key as keyof NonNullable<RouterCardData["counts"]>];return value===null||Number.isSafeInteger(value)&&value>=0;
          })))throw Error("Invalid router card.");
        if(!stopped)setLive({seed:data,routerId,data:next});
      }catch{
        if(!stopped)setLive(previous=>{
          const known=previous?.seed===data&&previous.routerId===routerId?previous.data:data;
          return {seed:data,routerId,data:{...known,online:null,states:Object.fromEntries(Object.keys(known.states).map(key=>[key,"Standby" as const])),counts:known.counts?{total:null,online:null,offline:null,disabled:null}:null}};
        });
      }finally{if(!stopped)timer=setTimeout(refresh,refreshSeconds*1000);}
    };
    timer=setTimeout(refresh,refreshSeconds*1000);
    return()=>{stopped=true;controller.abort();clearTimeout(timer);};
  },[data,routerId,refreshSeconds]);
  const summary=current.counts;
  const modeList=<div className="device-mode-list" aria-label={t("Connection modes in priority order")}>{modes.filter(mode=>Object.hasOwn(current.states,mode.key)).map((mode,index)=>{
      const status=current.states[mode.key]??"Standby";
      return <span className="device-pill" data-status={status} key={mode.key} title={t("Priority")+" "+(index+1)}><i aria-hidden="true"/>{t(mode.label)}<span>{t(status)}</span></span>;
    })}</div>;
  const counts=summary&&<dl className="subscriber-summary" aria-label={t("PPPoE accounts")}>{([["Total PPPoE","total"],[current.countsBasis==="sessions"?"Active sessions":"Active / Online","online"],["Offline","offline"],["Disabled","disabled"]] as const).map(([label,key])=><div key={key} data-kpi={key} title={key==="disabled"?t("Disabled accounts are included in the total."):key==="online"&&current.countsBasis==="sessions"?t("Active sessions may include multiple sessions per account and RADIUS users."):undefined}><dt>{t(label)}</dt><dd>{summary[key]?.toLocaleString()??"—"}</dd></div>)}</dl>;
  const entries=Object.entries(current.metrics),metric=([key,v]:[string,string|number|null])=><div key={key}><dt>{t(key)}</dt><dd>{key==="Last Poll"&&typeof v==="string"?<><time dateTime={v.includes("T")?v:v.replace(" ","T")+"Z"}>{v.replace("T"," ").replace(/(?:\.\d+)?Z$/,"")} UTC</time>{layout==="wide"&&<RouterObservationAge at={v}/>}</>:v??"—"}{key==="Last Poll"&&interval&&<small>{interval}{t("s interval")}</small>}</dd></div>;
  if(layout!=="wide")return <>{renderHeader?.(current)}{modeList}{counts}<dl className="device-metrics">{entries.map(metric)}</dl></>;
  const identity=entries.filter(([key])=>key==="RouterOS"||key==="Last Poll"),metrics=entries.filter(([key])=>key!=="RouterOS"&&key!=="Last Poll");
  return <div className="router-wide-content" data-has-telemetry={!!telemetry}>
    <div className="router-wide-identity" data-section-key="network.router.identity">{renderHeader?.(current)}{identity.length>0&&<dl className="device-metrics router-identity-metrics">{identity.map(metric)}</dl>}{modeList}</div>
    <div className="router-wide-metrics" data-section-key="network.router.metrics">{counts}{metrics.length>0&&<dl className="device-metrics">{metrics.map(metric)}</dl>}</div>
    {telemetry&&<div className="router-wide-telemetry" data-section-key="network.router.telemetry">{telemetry}</div>}
  </div>;
}
