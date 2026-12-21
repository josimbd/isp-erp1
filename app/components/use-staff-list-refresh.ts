import {useEffect,useLayoutEffect,useRef} from "react";

const INTERVAL=30_000;
type RefreshState={state:"idle"|"loading";revalidate:()=>Promise<void>};
type Options={revalidator:RefreshState;navigation:{state:string};root:string;revision:unknown;busy?:boolean};
type ScrollAnchor={root:HTMLElement;wrap:HTMLElement|null;left:number;rowId:string|null;top:number;revision:unknown;loading:boolean};

// Automatic refresh is read-only. Never interrupt an open row/column menu,
// text entry, or a modal (including a bill receipt / customer action dialog).
function interacting(root:HTMLElement){
 const focused=document.activeElement;
 return !!document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')||
  !!root.querySelector('details.list-row-actions[open], .staff-col-settings[open], .list-columns[open], .roster-page-more[open], .ocm-column-menu[open]')||
  !!(focused&&root.contains(focused)&&focused.matches('input,select,textarea,[contenteditable="true"]'));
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
 const latest=useRef(options);
 latest.current=options;
 const anchor=useRef<ScrollAnchor|null>(null);
 useLayoutEffect(()=>{
  const a=anchor.current;if(!a)return;
  if(options.navigation.state!=="idle"){anchor.current=null;return;}
  if(options.revalidator.state!=="idle"){a.loading=true;return;}
  if(a.loading||a.revision!==options.revision){anchor.current=null;restore(a);}
 },[options.revalidator.state,options.navigation.state,options.revision]);
 useEffect(()=>{
  let active=true,inFlight=false,last=Date.now();
  const invalidate=()=>{anchor.current=null;};
  const refresh=async()=>{
   const current=latest.current,root=document.querySelector<HTMLElement>(current.root);
   if(!active||inFlight||!root||document.visibilityState!=="visible"||
    current.busy||current.navigation.state!=="idle"||current.revalidator.state!=="idle"||
    interacting(root)||Date.now()-last<INTERVAL)return;
   last=Date.now();inFlight=true;anchor.current=capture(root,current.revision);
   try{await current.revalidator.revalidate();}catch{anchor.current=null;}
   finally{inFlight=false;}
  };
  const timer=window.setInterval(()=>{void refresh();},INTERVAL);
  const visible=()=>{if(document.visibilityState==="visible")void refresh();else invalidate();};
  const inputEvents=["pointerdown","wheel","touchstart","keydown","resize"] as const;
  for(const event of inputEvents)window.addEventListener(event,invalidate,{capture:true,passive:true});
  document.addEventListener("visibilitychange",visible);
  return()=>{active=false;anchor.current=null;window.clearInterval(timer);document.removeEventListener("visibilitychange",visible);for(const event of inputEvents)window.removeEventListener(event,invalidate,true);};
 },[]);
}
