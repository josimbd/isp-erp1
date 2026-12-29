import {useContext,useEffect,useLayoutEffect,useRef} from "react";
import {AutoSyncContext,appliesCustomerEvent} from "../lib/staff-auto-sync";
import {subscribeCustomerUpdates} from "../lib/customer-updates";
import {createEventBus} from "../../src/core/eventBus";

const INTERVAL=30_000;
type RefreshState={state:"idle"|"loading";revalidate:()=>Promise<void>};
type Options={revalidator:RefreshState;navigation:{state:string};root:string;revision:unknown;busy?:boolean;fallback?:boolean;eventOnly?:boolean;defaultInterval?:number;refreshKey?:string;active?:boolean;guard?:()=>boolean};
type ScrollAnchor={root:HTMLElement;wrap:HTMLElement|null;left:number;rowId:string|null;top:number;revision:unknown;loading:boolean};

// Automatic refresh is read-only. Never interrupt an open row/column menu,
// text entry, or a modal (including a bill receipt / customer action dialog).
function interacting(root:HTMLElement,committed=false){
 const focused=document.activeElement,editing=focused?.matches('input,select,textarea,[contenteditable="true"]');
 const modal=committed
  ?'dialog[open]:not(.client-profile-drawer[data-roster-dialog="profile"]), [role="dialog"][aria-modal="true"]'
  :'dialog[open], [role="dialog"][aria-modal="true"]';
 const profile=committed?document.querySelector('dialog[open].client-profile-drawer[data-roster-dialog="profile"]'):null;
 // The profile drawer is read-only; its separate invoice editor remains a
 // blocking modal. Refresh committed totals without closing the profile.
 return !!document.querySelector(modal)||
  !!profile?.querySelector('form,textarea,[contenteditable="true"]')||
  !!root.querySelector('details.list-row-actions[open], .staff-col-settings[open], .list-columns[open], .roster-page-more[open], .ocm-column-menu[open]')||
  !!(focused&&editing&&(root.contains(focused)||profile?.contains(focused)));
}
function capture(root:HTMLElement,revision:unknown):ScrollAnchor{
 const wrap=root.querySelector<HTMLElement>(".client-roster-wrap, .ocm-compact-scroll");
 const header=document.querySelector<HTMLElement>(".j-topbar")?.getBoundingClientRect().bottom??0;
 const first=window.scrollY>0?Array.from(root.querySelectorAll<HTMLElement>("tbody tr[data-client-id]")).find(row=>{
  const box=row.getBoundingClientRect();return box.height>0&&box.bottom>Math.max(0,header)&&box.top<window.innerHeight;
 }):undefined;
 return {root,wrap,left:wrap?.scrollLeft??0,rowId:first?.dataset.clientId??null,top:first?.getBoundingClientRect().top??0,revision,loading:false};
}
function restore(anchor:ScrollAnchor){
 if(!anchor.root.isConnected)return;
 if(anchor.wrap?.isConnected&&Math.abs(anchor.wrap.scrollLeft-anchor.left)>1)anchor.wrap.scrollLeft=anchor.left;
 if(!anchor.rowId)return;
 const row=Array.from(anchor.root.querySelectorAll<HTMLElement>("tbody tr[data-client-id]")).find(x=>x.dataset.clientId===anchor.rowId);
 if(!row)return; // Filtered-out clients are not replaced with stale rows.
 const delta=row.getBoundingClientRect().top-anchor.top;
 if(Math.abs(delta)>1)window.scrollBy({top:delta,behavior:"instant"});
}

/** Single timer across router loading/idle renders; only actual loader data is
 * rendered. Preserve the table viewport after an unattended read, but do not
 * restore scroll after any operator interaction or intentional navigation. */
export function useStaffListRefresh(options:Options){
 const context=useContext(AutoSyncContext),latest=useRef({options,context});
 latest.current={options,context};
 const anchor=useRef<ScrollAnchor|null>(null),lock=useRef(false);
 const routeKey=context?.key??options.root;
 const key=JSON.stringify([routeKey,options.refreshKey??""]);
 const mode=context?.policy;
 const owner=options.active!==false&&(context?!!mode&&mode.dedicated!==!!options.fallback:!options.fallback);
 const ready=context?.ready??true,enabled=context?.enabled??true;
 const interval=context?.interval??options.defaultInterval??INTERVAL;
 const eventOnly=mode?.eventOnly||options.eventOnly;
 const dirty=useRef(new Set<Element>()),manualSeen=useRef({key,value:context?.manual??0});
 const queueManual=useRef<()=>void>(()=>{});
 const observed=useRef({state:options.revalidator.state,at:0});
 const last=useRef<number|null>(null);
 useEffect(()=>{dirty.current.clear(); last.current=null;},[key]);
 useLayoutEffect(()=>{
  if(observed.current.state==="loading"&&options.revalidator.state==="idle")observed.current.at=Date.now();
  observed.current.state=options.revalidator.state;
  const a=anchor.current;if(!a)return;
  if(options.navigation.state!=="idle"){anchor.current=null;return;}
  if(options.revalidator.state!=="idle"){a.loading=true;return;}
  if(a.loading||a.revision!==options.revision){anchor.current=null;restore(a);}
 },[options.revalidator.state,options.navigation.state,options.revision]);
 useEffect(()=>{
  if(options.active===false&&context?.policy?.dedicated&&!options.fallback&&context.ready)
   context.update(routeKey,{phase:"inactive",last:last.current,manual:false});
 },[key,options.active,ready]);
 useEffect(()=>{
  if(!owner||!ready||(!context&&eventOnly))return;
  let active=true,pending:"manual"|"customer"|"timer"|null=null,pendingAt=0,failures=0;
  let timer:number|undefined,deferred:number|undefined;
  const scope=Symbol(),bus=createEventBus(scope);
  const report=(phase:"ready"|"syncing"|"deferred"|"success"|"failed",manual=false)=>
   latest.current.context?.update(routeKey,{phase,last:last.current,manual});
  const invalidate=()=>{anchor.current=null;};
  const dirtyInput=(event:Event)=>{
   const el=event.target;
   if(!(el instanceof HTMLElement)||el.closest("[data-auto-sync-panel]")||!el.matches('input:not([type="checkbox"]):not([type="radio"]),select,textarea,[contenteditable="true"]'))return;
   if(el.closest(latest.current.options.root))dirty.current.add(el);
  };
  const schedule=()=>{
   if(timer!==undefined)window.clearTimeout(timer);
   timer=undefined;
   if(active&&enabled&&!eventOnly&&document.visibilityState==="visible")timer=window.setTimeout(()=>void bus.publish(scope,"ui:refresh",{reason:"timer"}),Math.min(interval*2**failures,300_000));
  };
  const drain=async()=>{
   if(!active||!pending)return;
   const {options:current,context:ctx}=latest.current,root=document.querySelector<HTMLElement>(current.root);
   if(ctx&&ctx.key!==routeKey)return;
   const manual=pending==="manual";
   if(!manual&&!enabled){pending=null;return;}
   if(pending==="customer"&&observed.current.at>pendingAt){pending=null;schedule();return;}
   for(const el of dirty.current)if(!el.isConnected)dirty.current.delete(el);
   if(document.visibilityState!=="visible"||!root||lock.current||current.busy||ctx?.busy||
    current.navigation.state!=="idle"||current.revalidator.state!=="idle"||
    interacting(root,pending==="customer")||dirty.current.size||current.guard?.()===false){
    if(manual)report("deferred",true);
    if(document.visibilityState==="visible"&&deferred===undefined)deferred=window.setTimeout(()=>{deferred=undefined;void drain();},1500);
    return;
   }
   pending=null;lock.current=true;anchor.current=capture(root,current.revision);report("syncing",manual);
   try{await current.revalidator.revalidate(); if(active){last.current=Date.now();failures=0;report("success",manual);}}
   catch{anchor.current=null;if(active){failures=Math.min(failures+1,4);report("failed",manual);}}
   finally{lock.current=false;if(active){schedule();if(pending)void drain();}}
  };
  const unsubscribeBus=bus.on("ui:refresh","UI_PORTAL",({reason})=>{
   if(!active||lock.current&&reason==="timer")return;
   if(reason!=="manual"&&!enabled)return;
   if(!pending||reason==="manual"||(reason==="customer"&&pending==="timer")){pending=reason;pendingAt=Date.now();}
   if(deferred!==undefined)window.clearTimeout(deferred);
   deferred=window.setTimeout(()=>{deferred=undefined;void drain();},reason==="customer"?50:0);
  });
  const unsubscribeCustomers=enabled&&mode?subscribeCustomerUpdates(update=>{
   if(appliesCustomerEvent(mode,update.customerId))void bus.publish(scope,"ui:refresh",{reason:"customer"});
  }):()=>{};
  queueManual.current=()=>void bus.publish(scope,"ui:refresh",{reason:"manual"});
  schedule();report("ready");
  let visibility=document.visibilityState;
  const visible=()=>{
   if(document.visibilityState===visibility)return;
   visibility=document.visibilityState;
   if(visibility==="visible"){
    if(pending)void drain();
    else if(enabled&&!eventOnly)void bus.publish(scope,"ui:refresh",{reason:"timer"});
   }else{
    invalidate();if(timer!==undefined)window.clearTimeout(timer);timer=undefined;
    if(deferred!==undefined)window.clearTimeout(deferred);deferred=undefined;
   }
  };
  const inputEvents=["pointerdown","wheel","touchstart","keydown","resize"] as const;
  for(const event of inputEvents)window.addEventListener(event,invalidate,{capture:true,passive:true});
  document.addEventListener("input",dirtyInput,true);document.addEventListener("change",dirtyInput,true);
  document.addEventListener("visibilitychange",visible);
  return()=>{active=false;anchor.current=null;queueManual.current=()=>{};window.clearTimeout(timer);window.clearTimeout(deferred);
   unsubscribeBus();unsubscribeCustomers();document.removeEventListener("input",dirtyInput,true);document.removeEventListener("change",dirtyInput,true);
   document.removeEventListener("visibilitychange",visible);for(const event of inputEvents)window.removeEventListener(event,invalidate,true);};
 },[key,owner,ready,enabled,interval,eventOnly]);
 useEffect(()=>{
  const value=context?.manual??0;
  if(manualSeen.current.key!==key){manualSeen.current={key,value};return;}
  if(owner&&ready&&value!==manualSeen.current.value){manualSeen.current.value=value;queueManual.current();}
 },[context?.manual,key,owner,ready]);
}
