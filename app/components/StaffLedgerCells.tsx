import {displayCalendarDate,displayMobile} from "../lib/display-format";
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from "react";
import {ledgerNetworkLabels,type NetworkField} from "../lib/ledger-network";
import {billingStatusLabel} from "../lib/billing-status";
import {ClientRemoteIpLink} from "./ClientNetworkDetails";
import {Link,useSearchParams} from "react-router";
import {createPortal} from "react-dom";
import {useUiLanguage} from "../lib/use-ui-language";
import {columnNames} from "../lib/list-layout";
import type {ListView} from "./ListColumns";

export const ledgerColumns=[
 ["code","C.Code",0,0],["username","ID/IP",1,1],["name","Cus. Name",2,2],["phone","Mobile Number",3,3],["zone","Zone",4,4],
 ["clientType","Cus. Type",5,5],["connectionType","Conn. Type",6,6],["package","Package",8,8],["speed","Speed",8,9],["expire","Ex.Date",11,10],
 ["monthly","M.Bill",12,11],["received","Received",13,12],["vat","VAT",14,13],["due","Balance Due",15,14],["advance","Advance",16,15],
 ["paymentDate","Payment Date",17,16],["server","Server",18,17],
] as const;
export const ledgerOrder=["select",...ledgerColumns.map(([key])=>"ledger-"+key),"control","status","actions"];
type LedgerList="clients"|"billing"|"monitoring";
type Combined=Record<string,string[]>;
type Field={key:string;label:string;field:string};
const extras=[["address","Address",7,7],["presence","M.Status",19,18],["billState","B.Status",22,19]] as const;
const combinations=createContext({sources:[] as Field[],groups:{} as Combined,update:(_v:Combined)=>{}});
export const useLedgerGroups=()=>useContext(combinations);
type Presence = "online"|"offline"|"unknown";
const portraitRefresh=createContext<{visible:boolean;pending:number|null;failed:number|null;read:(id:number)=>void}>({visible:false,pending:null,failed:null,read:()=>{}});
export function StaffLedgerProvider({list,owner,view,fields,children,showPresence=false,revalidate,networkFields}:{networkFields?:NetworkField[];showPresence?:boolean;revalidate?:()=>Promise<void>;list:LedgerList;owner?:string;view?:ListView;fields?:Record<string,boolean>;children:ReactNode}){
 const {t}=useUiLanguage(),[groups,setGroups]=useState<Combined>({}),[storage,setStorage]=useState("");
 const sources:Field[]=[...ledgerColumns,...extras].flatMap(([key,label,c,b])=>{const field="c"+(list==="billing"?b:c),item=view?.items.find(x=>x.place==="column"&&x.id===field);
  if(view&&(!item||item.enabled===false)||fields?.[key]===false)return [];
  return [{key,label:item&&item.label!==columnNames[list==="billing"?"billing":"clients"][list==="billing"?b:c]?t(item.label):t(label),field}];
 });
 for(const key of networkFields||[])sources.push({key,label:t(ledgerNetworkLabels[key]),field:"c"+(list==="billing"?18:19)});
 const [params,setParams]=useSearchParams();
 const wanted=[...new Set(Object.entries(groups).filter(([dst])=>sources.some(s=>s.key===dst)).flatMap(([,keys])=>keys).filter(k=>networkFields?.includes(k as NetworkField)))].sort().join(",");
 useEffect(()=>{if(!storage||!owner||storage!=="jupiter.ledger-groups.v2."+location.host+"."+encodeURIComponent(owner)+".shared"||(params.get("ledger_info")||"")===wanted)return;const q=new URLSearchParams(params);if(wanted)q.set("ledger_info",wanted);else q.delete("ledger_info");setParams(q,{replace:true,preventScrollReset:true})},[storage,owner,list,params,setParams,wanted]);
 const valid=(v:unknown):Combined=>{if(!v||typeof v!=="object")return {};const pairs:Combined={};for(const [dst,src] of Object.entries(v)){if(!ledgerColumns.some(c=>c[0]===dst)||!Array.isArray(src))continue;pairs[dst]=[...new Set(src.filter((k):k is string=>typeof k==="string"&&k!==dst&&([...ledgerColumns,...extras].some(c=>c[0]===k)||Object.hasOwn(ledgerNetworkLabels,k))))];}return pairs};
 useEffect(()=>{const k=owner?"jupiter.ledger-groups.v2."+location.host+"."+encodeURIComponent(owner)+".shared":"";let saved:Combined={};try{if(k){
    const old="jupiter.ledger-groups.v1."+location.host+"."+encodeURIComponent(owner||"")+".";
    if(!localStorage.getItem(k))localStorage.setItem(k,JSON.stringify(valid(JSON.parse(localStorage.getItem(old+"monitoring")||"{}"))));
    saved=valid(JSON.parse(localStorage.getItem(k)||"{}"));
    for(const name of ["clients","billing","monitoring"])localStorage.removeItem(old+name);
   }}catch{}setStorage(k);setGroups(saved);
   const sync=()=>{try{if(k)setGroups(valid(JSON.parse(localStorage.getItem(k)||"{}")))}catch{}};
   const changed=(e:StorageEvent)=>{if(e.key===k)sync();};
   window.addEventListener("storage",changed);window.addEventListener("jupiter-shared-ledger-groups",sync);
   return()=>{window.removeEventListener("storage",changed);window.removeEventListener("jupiter-shared-ledger-groups",sync);};},[list,owner]);
 const update=(value:Combined)=>{const next=valid(value);setGroups(next);try{if(storage){localStorage.setItem(storage,JSON.stringify(next));window.dispatchEvent(new Event("jupiter-shared-ledger-groups"));}}catch{}};
 const active=useRef<number|null>(null),[pending,setPending]=useState<number|null>(null),[failed,setFailed]=useState<number|null>(null);
 const visible=showPresence&&sources.some(s=>s.key==="presence" );
 const read=async(id:number)=>{
  if(!visible||!revalidate||active.current!==null)return;
  active.current=id;setPending(id);setFailed(null);
  try{await revalidate()}catch{setFailed(id)}finally{active.current=null;setPending(null)}
 };
 return <portraitRefresh.Provider value={{visible,pending,failed,read}}><combinations.Provider value={{sources,groups,update}}>{children}</combinations.Provider></portraitRefresh.Provider>;
}
const money=(v:unknown)=>v==null||v===""||!Number.isFinite(Number(v))?"—":Number(v).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
const text=(v:unknown)=>v==null||v===""?"—":String(v);
const ledgerDate=(v:unknown,day=false)=>{const s=text(v),m=/^(\d{4})-(\d{2})-(\d{2})/.exec(s);if(!m)return s;const month=Number(m[2]);if(month<1||month>12)return s;return day?String(Number(m[3])):displayCalendarDate(s)};
/** Authorized photo only. The existing scoped document route remains the
 * source of truth; no NID/document keys or external storage URLs are exposed. */
export function RosterPhoto({id,name,photo,className,children}:{id:number;name:string;photo:boolean;className:string;children?:ReactNode}){
 const {t}=useUiLanguage(),trigger=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLDialogElement>(null),stage=useRef<HTMLDivElement>(null);
 const [failed,setFailed]=useState(""),[container,setContainer]=useState<HTMLElement|null>(null),[zoom,setZoom]=useState(100);
 const src="/api/customer-documents/"+Number(id)+"/photo";
 const initials=name.trim().split(/\s+/u).slice(0,2).map(word=>Array.from(word)[0]).join("");
 const available=photo&&Number.isSafeInteger(id)&&id>0&&failed!==src;
 useEffect(()=>{if(container&&available&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[container,available,src]);
 useEffect(()=>{if(!available)setContainer(null)},[available]);
 const adjust=(step:number)=>setZoom(value=>Math.min(400,Math.max(100,value+step)));
 useEffect(()=>{
  const element=stage.current;
  if(!container||!available||!element)return;
  let distance=0;
  const wheel=(event:WheelEvent)=>{
   if(event.ctrlKey||event.metaKey||!event.deltaY)return;
   event.preventDefault();
   const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?120:1);
   setZoom(value=>Math.min(400,Math.max(100,value-Math.sign(delta)*Math.min(25,Math.max(1,Math.round(Math.abs(delta)/4))))));
  };
  const pinch=(event:TouchEvent)=>{
   if(event.touches.length!==2){distance=0;return;}
   if(event.cancelable)event.preventDefault();
   const [a,b]=Array.from(event.touches),next=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
   if(distance>0&&next>0){const ratio=next/distance;setZoom(value=>Math.min(400,Math.max(100,value*ratio)));}
   distance=next;
  };
  element.addEventListener("wheel",wheel,{passive:false});
  element.addEventListener("touchstart",pinch,{passive:false});
  element.addEventListener("touchmove",pinch,{passive:false});
  element.addEventListener("touchend",pinch);
  element.addEventListener("touchcancel",pinch);
  return ()=>{
   element.removeEventListener("wheel",wheel);element.removeEventListener("touchstart",pinch);element.removeEventListener("touchmove",pinch);
   element.removeEventListener("touchend",pinch);element.removeEventListener("touchcancel",pinch);
  };
 },[container,available,src]);
 const close=()=>{setContainer(null);trigger.current?.focus({preventScroll:true});};
 return <span className={className}><span aria-hidden="true">{initials||"•"}</span>{available&&<button ref={trigger} className="roster-photo-trigger" type="button" aria-label={t("View customer photo")+" · "+name} aria-haspopup="dialog" onClick={event=>{event.stopPropagation();const shell=event.currentTarget.closest<HTMLElement>(".j-shell");if(shell){setZoom(100);setContainer(shell);}}}><img src={src} alt="" loading="lazy" decoding="async" onError={()=>setFailed(src)}/></button>}{children}
 {container&&available&&createPortal(<dialog ref={dialog} className="roster-photo-dialog" aria-label={t("Customer photo")+" · "+name} onClose={close} onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close()}}><header><strong>{name}</strong><button type="button" autoFocus onClick={()=>dialog.current?.close()}>{t("Close")}</button></header><div ref={stage} tabIndex={0} className="roster-photo-stage" aria-label={t("Photo zoom")} onKeyDown={event=>{
  if(["+","=","-","0"].includes(event.key)){event.preventDefault();if(event.key==="0")setZoom(100);else adjust(event.key==="-"?-25:25);}
 }}><img src={src} alt={name} className="roster-photo-full" style={{width:zoom+"%",maxWidth:"none",maxHeight:zoom===100?"calc(100dvh - 150px)":"none"}} onError={()=>setFailed(src)}/></div>
 <div className="roster-photo-controls" role="group" aria-label={t("Photo zoom")}><button type="button" aria-label={t("Zoom out")} onClick={()=>adjust(-25)} disabled={zoom<=100}>−</button><button type="button" aria-label={t("Reset zoom")} onClick={()=>setZoom(100)}>{Math.round(zoom)}%</button><button type="button" aria-label={t("Zoom in")} onClick={()=>adjust(25)} disabled={zoom>=400}>+</button></div></dialog>,container)}</span>;
}
function LedgerName({id,name,photo,status,checkedAt,children}:{id:number;name:string;photo:boolean;status:unknown;checkedAt:unknown;children?:ReactNode}){
 const {t}=useUiLanguage(),refresh=useContext(portraitRefresh);
 const raw=String(checkedAt??"").trim().replace(" ","T"),ts=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw)?raw:raw+"Z");
 const age=Date.now()-ts,busy=refresh.pending===id;
 const presence:Presence=refresh.failed!==id&&age>=0&&age<=300_000&&(status==="online"||status==="offline")?status:"unknown";
 const [,tick]=useState(0);
 useEffect(()=>{if(!refresh.visible||presence==="unknown")return;const timer=window.setTimeout(()=>tick(n=>n+1),Math.max(0,ts+300_001-Date.now()));return ()=>window.clearTimeout(timer)},[refresh.visible,presence,ts]);
 const label=t(presence==="online"?"Online":presence==="offline"?"Offline":"Unknown");

 return <span className="staff-ledger-person"><RosterPhoto id={id} name={name} photo={photo} className="ledger-portrait">
 {refresh.visible&&<><span className="ledger-presence-dot" data-presence={presence} role="img" aria-label={label} title={label}/><button type="button" className="ledger-photo-sync" aria-label={t("Refresh connection status")+" · "+name} title={t("Refresh connection status")+" · "+label} aria-busy={busy} aria-disabled={refresh.pending!==null} onClick={event=>{event.stopPropagation();refresh.read(id)}}><svg viewBox="0 0 24 24" focusable="false" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 8a7.5 7.5 0 0 1 13-2L20 9M4 15l1.5 3a7.5 7.5 0 0 0 13-2"/></svg></button></>}</RosterPhoto>
 <span className="ledger-person-lines">
  <Link className="staff-ledger-name ledger-name-text" to={"/customers/"+id}>{name}</Link>
  {children}
 </span></span>;
}
// A manual reading stays local to this row and expires before the next refresh.
// Printing, sorting or opening a list must never initiate a router request.
function CheckRemoteIp({id,list}:{id:number;list:LedgerList}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const [ip,setIp]=useState(""),[failed,setFailed]=useState(false),[busy,setBusy]=useState(false);
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>pending.current?.abort(),[]);
 useEffect(()=>{
  if(!ip)return;
  const timer=window.setTimeout(()=>setIp(""),30_000);
  return ()=>window.clearTimeout(timer);
 },[ip]);
 const read=async()=>{
  if(pending.current)return;
  const controller=new AbortController();
  pending.current=controller;setBusy(true);setFailed(false);
  try{
   const result=await fetch("/api/client-remote-ip?customer_id="+id+"&list="+list,{
    credentials:"same-origin",cache:"no-store",headers:{"X-Requested-With":"JupiterERP"},signal:controller.signal
   });
   const data=result.ok?await result.json() as {success?:boolean;customer_id?:number;ip?:string}:null;
   if(!data?.success||data.customer_id!==id||typeof data.ip!=="string"||!data.ip)throw Error();
   if(!controller.signal.aborted)setIp(data.ip);
  }catch{if(!controller.signal.aborted)setFailed(true)}
  finally{pending.current=null;if(!controller.signal.aborted)setBusy(false)}
 };
 if(ip)return <span data-ledger-live-ip><ClientRemoteIpLink state="live" ip={ip}/></span>;
 const hint=failed?(bn?"বর্তমান IP পাওয়া যায়নি। আবার দেখুন":"No verified IP available. Try again"):(bn?"বর্তমান PPPoE IP দেখুন":"Check current PPPoE IP");
 return <button type="button" data-menu-key="check-client-remote-ip" className="ledger-ip-refresh" title={hint} aria-label={hint}
  aria-busy={busy} disabled={busy} onClick={e=>{e.stopPropagation();void read()}}>
  {busy?"IP …":failed?(bn?"IP নেই ↻":"IP unavailable ↻"):"IP ↻"}
 </button>;
}
export function StaffLedgerCells({list,view,row,fields}:{list:"clients"|"billing"|"monitoring",view?:ListView,row?:Record<string,any>,fields?:Record<string,boolean>}){
 const {t,language}=useUiLanguage(),{sources,groups}=useLedgerGroups(),bill=list==="billing",r=row||{},value:Record<string,unknown>={...r.ledgerNetworkValues,code:r.client_code,username:r.username,name:r.name,phone:displayMobile(r.mobile_number||r.phone),zone:r.zone_name,clientType:r.client_type,connectionType:r.connection_type,package:r.package_name||r.mikrotik_profile,speed:r.speed_label||(r.speed_mbps==null?undefined:String(r.speed_mbps)+" Mbps"),expire:ledgerDate(r.expire_date,true),monthly:money(r.monthly_bill),received:money(bill?r.period_received:r.received),vat:money(bill?r.period_vat:r.customer_vat),due:money(bill?r.period_due:r.due),advance:money(r.advance),paymentDate:ledgerDate(bill?r.period_last_payment:r.last_payment||r.payment_date),server:r.server_name,address:r.address,presence:r.live_status||r.connection_status,billState:billingStatusLabel(r.billing_status,language==="bn")};
 // Authorization is evaluated by each loader. Only a verified current PPPoE
 // observation can supply the ID/IP line. Never substitute the assigned address.
 const sample=list==="monitoring"?r.network:r.live_traffic;
 const ipAllowed=["remoteAddress","server","presence"].every(k=>sources.some(f=>f.key===k));
 const remote=ipAllowed&&sample?.ip_state==="live"&&typeof sample.live_pppoe_ip==="string"?sample.live_pppoe_ip.trim():"";
 const manual=ipAllowed&&!remote&&sample?.ip_state!=="ambiguous"&&value.presence==="online"&&r.username&&Number.isSafeInteger(r.id)&&
  <span data-list-col={bill?"c17":"c18"}><span data-list-col={bill?"c18":"c19"}>
   <CheckRemoteIp key={JSON.stringify([r.id,r.username,r.last_checked_at,list])} id={r.id} list={list}/>
  </span></span>;
 const address=remote&&<span data-list-col={bill?"c17":"c18"} data-ledger-live-ip>
  <span data-list-col={bill?"c18":"c19"}><ClientRemoteIpLink ip={remote} state="live"/></span>
 </span>;
 // Only tone an amount already present in the authorized Due cell.
 const due=bill?r.period_due:r.due;
 const balanceTone=value.due==="—"||Number(due)<0?undefined:Number(due)>0?"due":"clear";
 return <>{ledgerColumns.map(([key,label,clientId,billId])=>{
  const index=bill?billId:clientId,field="c"+index,item=view?.items.find(x=>x.place==="column"&&x.id===field);
  if((view&&(!item||item.enabled===false))||fields?.[key]===false)return null;
  const attr={"data-list-col":field,"data-ledger-key":key,className:"staff-ledger-cell","data-list-ink":item?.text||undefined,"data-list-paper":item?.background||undefined};
  if(!row)return <th {...attr} key={key} scope="col">{item&&item.label!==columnNames[bill?"billing":"clients"][index]?t(item.label):t(label)}</th>;
  const extra=(groups[key]||[]).map(id=>{
   if(id==="remoteAddress"&&key==="username")return null;
   const src=sources.find(f=>f.key===id);
   if(!src)return null;
   const v=text(id==="remoteAddress"?remote:value[id]);
   if(!v.trim()||v==="—")return null;
   return <span key={id} className="ledger-extra-line" data-ledger-extra={id} data-source-field={src.field}>{id==="remoteAddress"?address:v}</span>;
  });
  return <td {...attr} key={key} data-balance-tone={key==="due"?balanceTone:undefined} title={key==="expire"?text(r.expire_date):text(value[key])}>
   {key==="name"&&row.id?<LedgerName id={row.id} name={text(value[key])} photo={Number(row.has_profile_photo)===1} status={list==="monitoring"?r.live_status:r.connection_status} checkedAt={r.last_checked_at}>{extra}</LedgerName>:
    <>{text(value[key])}{key==="username"&&(address||manual)}{extra}</>}
  </td>;
 })}</>
}
