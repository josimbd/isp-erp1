import {useUiLanguage} from "../lib/use-ui-language";
import {useEffect,useState} from "react";
import {observationAge,observationTime} from "../lib/router-workspace-display";

const listeners=new Set<(now:number)=>void>();
let timer:number|undefined;
function tick(){if(document.visibilityState!=="hidden")for(const listener of listeners)listener(Date.now());}
function sync(){
  if(listeners.size&&document.visibilityState!=="hidden"){
    if(timer===undefined)timer=window.setInterval(tick,1000);
    tick();
  }else if(timer!==undefined){window.clearInterval(timer);timer=undefined;}
}
/** One display clock for visible router workspaces. It never fetches or writes. */
export function useRouterDisplayTime(){
  const [now,setNow]=useState<number|null>(null);
  useEffect(()=>{
    if(!listeners.size)document.addEventListener("visibilitychange",sync);
    listeners.add(setNow);sync();
    return()=>{listeners.delete(setNow);sync();if(!listeners.size)document.removeEventListener("visibilitychange",sync);};
  },[]);
  return now;
}
export function RouterObservationAge({at,label="ago"}:{at:string|null|undefined;label?:string}){
  const {t}=useUiLanguage();
  const now=useRouterDisplayTime(),stamp=observationTime(at);
  return <span className="router-observation-age" aria-live="off" title={t("Elapsed since the recorded observation (DD.HH.MM.SS)")}>{stamp===null?t("No observation"):t(observationAge(at,now))+" "+t(label)}</span>;
}
