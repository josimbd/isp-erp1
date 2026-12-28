import {observationTime,type RouterTrafficReading} from "./router-workspace-display";

export type PreviewInterface={name:string;type:string;running:boolean};
export type LiveTrafficSample={success:true;routerId:number;interface:string;transport:string;traffic:RouterTrafficReading};
export const livePreviewDurationMs=30_000;
export const livePreviewTargetMs=1_000;
const directModes=["api","api_ssl","cf_direct","direct_rest","tunnel_rest"];
const validName=(name:unknown):name is string=>typeof name==="string"&&name.trim().length>0&&name.length<=128&&!/[\u0000-\u001f\u007f,]/.test(name)&&!/^(?:all|\*)$/i.test(name);
export function validPreviewInterfaces(value:unknown,id:number):value is {success:true;routerId:number;transport:string;interfaces:PreviewInterface[];truncated:boolean}{
  if(!value||typeof value!=="object")return false;
  const v=value as Record<string,unknown>;
  return v.success===true&&v.routerId===id&&directModes.includes(String(v.transport))&&typeof v.truncated==="boolean"&&Array.isArray(v.interfaces)&&v.interfaces.length<=256&&
    v.interfaces.every(row=>row&&validName(row.name)&&typeof row.type==="string"&&row.type.length<=64&&typeof row.running==="boolean")&&new Set(v.interfaces.map(row=>row.name)).size===v.interfaces.length;
}
export function validPreviewSample(value:unknown,id:number,name:string):value is LiveTrafficSample{
  if(!value||typeof value!=="object")return false;
  const v=value as LiveTrafficSample,t=v.traffic;
  return v.success===true&&v.routerId===id&&v.interface===name&&directModes.includes(v.transport)&&!!t&&
    typeof t.rx_bps==="number"&&Number.isFinite(t.rx_bps)&&t.rx_bps>=0&&typeof t.tx_bps==="number"&&Number.isFinite(t.tx_bps)&&t.tx_bps>=0&&
    typeof t.observed_at==="string"&&observationTime(t.observed_at)!==null;
}
export class LivePreviewError extends Error{
  constructor(message:string,readonly accessChanged=false){super(message);}
}
export async function previewJson(response:Response):Promise<unknown>{
  if([401,403,404].includes(response.status))throw new LivePreviewError("Live traffic access changed. Refresh the router workspace.",true);
  const body:unknown=await response.json().catch(()=>null);
  if(!response.ok){
    const error=body&&typeof body==="object"?(body as Record<string,unknown>).error:null;
    const allowed=["Invalid live traffic request.","Select one interface for live traffic.","Router is in maintenance mode.",
      "Live preview requires an enabled API, API-SSL or HTTPS/REST route. Agent and SNMP reports keep their configured interval.",
      "No enabled API route returned a verified live interface reading. Check the connection and router read permissions."];
    throw new LivePreviewError(typeof error==="string"&&allowed.includes(error)?error:"Live traffic is unavailable. Check the selected connection.");
  }
  return body;
}
type Runtime={now:()=>number;request:(url:string,options:RequestInit)=>Promise<Response>;visible:()=>boolean;
  schedule:(callback:()=>void,delay:number)=>ReturnType<typeof setTimeout>;cancel:(timer:ReturnType<typeof setTimeout>)=>void};
type Options={routerId:number;interfaceName:string;onSample:(sample:LiveTrafficSample)=>void;onEnd:(message:string,error?:LivePreviewError)=>void};
let active:{stop:(message:string)=>void}|null=null;

/** Only one explicit preview in this page may sample a router. Each request
 * finishes before another starts; the lifetime and count are bounded even when
 * a transport is slow. No browser storage, synthetic points or background loop. */
export function startRouterLivePreview(options:Options,runtime?:Partial<Runtime>){
  if(!Number.isSafeInteger(options.routerId)||options.routerId<1||!validName(options.interfaceName))throw new Error("Select a router and one interface.");
  // Native browser fetch/timer functions reject an arbitrary object receiver.
  // Invoke these callbacks directly so both browser functions and injected
  // runtime implementations retain their intended standalone calling contract.
  const {now,request,visible,schedule,cancel}:Runtime={now:Date.now,request:fetch,visible:()=>document.visibilityState==="visible",schedule:setTimeout,cancel:clearTimeout,...runtime};
  active?.stop("Stopped because another router preview started.");
  const controller=new AbortController(),deadline=now()+livePreviewDurationMs;
  let next:ReturnType<typeof setTimeout>|undefined,expiry:ReturnType<typeof setTimeout>|undefined,ended=false,count=0,lastAt:number|null=null;
  function finish(message:string,error?:LivePreviewError){
    if(ended)return;ended=true;controller.abort();
    if(next!==undefined)cancel(next);if(expiry!==undefined)cancel(expiry);
    if(active===owner)active=null;
    options.onEnd(message,error);
  }
  const owner={stop:(message:string)=>finish(message)};active=owner;
  const current=()=>!ended&&active===owner&&!controller.signal.aborted;
  async function sample(){
    if(!current())return;
    if(!visible()){finish("Paused while this page is hidden.");return;}
    if(now()>=deadline||count>=30){finish("30-second preview finished.");return;}
    const started=now();count++;
    try{
      const url="/api/mikrotik/workspace?tab=routers&router_id="+options.routerId+"&live_traffic=sample&interface="+encodeURIComponent(options.interfaceName);
      const value=await previewJson(await request(url,{signal:controller.signal,credentials:"same-origin",cache:"no-store"}));
      if(!current())return;
      if(!validPreviewSample(value,options.routerId,options.interfaceName))throw new LivePreviewError("The router returned an invalid live traffic sample.");
      const at=observationTime(value.traffic.observed_at)!;
      if(lastAt===null||at>lastAt){lastAt=at;options.onSample(value);}
      if(!current())return;
      if(now()>=deadline||count>=30){finish("30-second preview finished.");return;}
      next=schedule(()=>{next=undefined;void sample();},Math.max(0,livePreviewTargetMs-(now()-started)));
    }catch(error){
      if(current())finish("Live preview stopped.",error instanceof LivePreviewError?error:new LivePreviewError("Live traffic could not be read. Check the selected connection."));
    }
  }
  expiry=schedule(()=>finish("30-second preview finished."),livePreviewDurationMs);
  void sample();
  return (message="Live preview stopped.")=>finish(message);
}
