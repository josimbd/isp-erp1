import {useLocalSettingsControls} from "./StudioWorkspace";
import type {ReactNode} from "react";
import {usePreferenceMenu} from "./use-preference-menu";
import {ledgerOrder,useLedgerGroups} from "./StaffLedgerCells";
import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

import {useSearchParams} from "react-router";
import {createPortal} from "react-dom";
import "../styles/shared-staff-lists.css";

type Column={key:string;label:string};
type Prefs={order:string[];hidden:string[];widths:Record<string,number>};
const empty=():Prefs=>({order:[],hidden:["ledger-clientType","ledger-connectionType","ledger-received","ledger-vat","ledger-advance","ledger-paymentDate"],widths:{}});
const profileEvent="jupiter-shared-ledger-profile";
const readPrefs=(key:string):Prefs=>{try{const v=JSON.parse(localStorage.getItem(key)||"null");if(!v)return empty();const safe=(a:unknown)=>Array.isArray(a)?[...new Set(a.filter((v):v is string=>typeof v==="string"&&/^[a-z0-9-]{1,55}$/i.test(v)))].slice(0,70):[];return {order:safe(v?.order),hidden:safe(v?.hidden),widths:Object.fromEntries(Object.entries(v?.widths||{}).filter(([k,n])=>/^[a-z0-9-]{1,55}$/i.test(k)&&Number.isInteger(n)&&Number(n)>=36&&Number(n)<=600).map(([key,n])=>[key,clamp(Number(n),key)]))}}catch{return empty()}};
function columnKey(el:HTMLElement){return el.dataset.ledgerKey?"ledger-"+el.dataset.ledgerKey:el.dataset.rosterGroup||(el.classList.contains("roster-select")?"select":el.classList.contains("ref-client-presence")?"presence":Array.from(el.classList).find(c=>c.startsWith("ref-invoice-")&&c!=="ref-invoice-cell")||"")}
// Keep the complete default ledger within the same desktop width budget.
// The control fits a 96px switch with inset space. Keep room for the
// approval count and for the Action label even with old saved widths.
const ledgerWidths:Record<string,number>={
 select:32,actions:64,control:108,status:110,"ledger-code":74,"ledger-username":84,
 "ledger-name":136,"ledger-phone":94,"ledger-zone":62,"ledger-clientType":65,
 "ledger-connectionType":68,"ledger-package":80,"ledger-speed":65,"ledger-expire":86,
 "ledger-monthly":64,"ledger-received":96,"ledger-vat":35,"ledger-due":79,
 "ledger-advance":80,"ledger-paymentDate":82,"ledger-server":68
};
const preferredWidth=(key:string)=>ledgerWidths[key]??55;
const weight=(key:string)=>key==="select"||key==="actions"?preferredWidth(key)+"px":"minmax("+preferredWidth(key)+"px,"+(({"ledger-name":1.65,"ledger-package":1.2,"ledger-phone":1.12,identity:1.75,contact:1.12,package:1.17,control:1.02,network:1.2,payment:1.1} as Record<string,number>)[key]??1)+"fr)";
// Received must fit its bold bilingual heading plus the separate sort button.
// Clamp older saved narrow widths too; every list uses the same grid track.
const floor=(key:string)=>["status","control","actions","select","ledger-received","ledger-expire"].includes(key)?preferredWidth(key):key==="ledger-name"?136:64;
const clamp=(n:number,key="")=>Math.min(600,Math.max(floor(key),Math.round(n)));
// A border-box table needs both border pixels in addition to the tracks.
const gridMinimum=(columns:string[],widths:Prefs["widths"])=>columns.reduce((sum,key)=>
 sum+(widths[key]?clamp(widths[key],key):preferredWidth(key)),2)+"px";
const sortKeys:Record<string,string>={identity:"name",contact:"zone",package:"package",presence:"presence",network:"server",payment:"expire",control:"presence",status:"state","ref-invoice-code":"code","ref-invoice-month":"month","ref-invoice-amount":"amount","ref-invoice-received":"received","ref-invoice-due":"due","ref-invoice-state":"state","ref-invoice-date":"date"};
export function StaffListTools({list,tableId,owner,limit=100,title,allowedSort,selectionAction}:{selectionAction?:ReactNode;list:"clients"|"billing"|"monitoring";tableId:string;owner?:string;allowedSort?:Record<string,boolean>;limit?:string|number;title:string}){
 const menu=usePreferenceMenu();
 const {t,language}=useUiLanguage(),root=useRef<HTMLDivElement>(null),[columns,setColumns]=useState<Column[]>([]),[prefs,setPrefs]=useState<Prefs>(empty),[storeKey,setStoreKey]=useState(""),drag=useRef(""),heads=useRef(new Map<string,HTMLTableCellElement>()),[epoch,setEpoch]=useState(0);
 const translate=useRef(t),syncGrid=useRef<(()=>void)|null>(null),lastColumnSignature=useRef("");translate.current=t;
 const [search,setSearch]=useSearchParams(),params={sort:search.get("sort"),dir:search.get("dir"),column:search.get("sort_column")};
 const updateQuery=(values:Record<string,string>)=>{const next=new URLSearchParams(search);next.delete("page");for(const [k,v] of Object.entries(values))next.set(k,v);setSearch(next,{replace:true,preventScrollReset:true})};
 const {sources,groups,update:updateGroups}=useLedgerGroups(),[destChoice,setDestChoice]=useState("name"),[choices,setChoices]=useState<string[]>([]);
 const destinations=sources.filter(s=>columns.some(c=>c.key==="ledger-"+s.key)),dest=destinations.some(s=>s.key===destChoice)?destChoice:destinations[0]?.key||"";
 const availableSources=sources.filter(s=>s.key!==dest&&!groups[dest]?.includes(s.key));
 const selected=choices.filter(key=>availableSources.some(s=>s.key===key));
 useEffect(()=>setChoices([]),[dest,list,owner]);
 const setWidth=(k:string,n:number)=>save({...prefs,widths:{...prefs.widths,[k]:clamp(n,k)}});

 useLayoutEffect(()=>{
  const table=document.getElementById(tableId),isLedger=table?.dataset.flatLedger!=="false";
  if(!owner){setStoreKey("");setPrefs(empty());return;}
  const suffix=location.host+"."+encodeURIComponent(owner);
  const legacy="jupiter.staff-grid.v1."+suffix+".";
  const key="jupiter.staff-grid.v2."+suffix+"."+(isLedger?"shared":"invoice");
  setStoreKey(key);
  try{
   if(!localStorage.getItem(key)){
    const initial=isLedger&&localStorage.getItem(legacy+"monitoring")?readPrefs(legacy+"monitoring"):empty();
    localStorage.setItem(key,JSON.stringify(initial));
   }
   // Retire only this staff/tenant's obsolete UI preference keys. Never
   // delete server data, database backups, or a different staff profile.
   if(isLedger)for(const name of ["clients","billing","monitoring"])localStorage.removeItem(legacy+name);
  }catch{}
  const apply=()=>setPrefs(readPrefs(key));apply();
  const changed=(event:StorageEvent)=>{if(event.key===key)apply();};
  window.addEventListener("storage",changed);window.addEventListener(profileEvent,apply);
  return()=>{window.removeEventListener("storage",changed);window.removeEventListener(profileEvent,apply);};
 },[owner,tableId]);
 useLayoutEffect(()=>{
  const section=root.current?.closest("[data-staff-list-root]");if(!section)return;
  let frame=0;const media=window.matchMedia("(min-width:1000px)");
  const render=()=>{const table=document.getElementById(tableId) as HTMLTableElement|null;if(!table||!table.tHead?.rows.length)return;
   // Keep a live desktop grid in place while React refreshes its rows. Tearing
   // down every slot before measuring forces a full layout and shifts actions
   // on wide Billing ledgers, especially when connection status revalidates.
   // The visibility menu changes the set of source headers, independently of
   // personal widths/order. Re-measure on that change, never on a row refresh.
   const visibility=section.querySelector<HTMLElement>("[data-column-visibility]")?.dataset.columnVisibility||"";
   const headerSignature=Array.from(table.tHead.rows[0].cells).map(columnKey).join("|");
   const existingGrid=table.dataset.measuredHeaders===headerSignature&&table.dataset.measuredVisibility===visibility&&media.matches&&table.dataset.personalGrid==="true"&&heads.current.size>0&&Array.from(heads.current.values()).every(th=>table.contains(th));
   if(!existingGrid){
    table.dataset.measuredVisibility=visibility;table.dataset.measuredHeaders=headerSignature;
    delete table.dataset.personalGrid;
    for(const el of table.querySelectorAll<HTMLElement>("[data-staff-col]")){delete el.dataset.staffCol;delete el.dataset.staffFirst;delete el.dataset.staffPinned;el.style.removeProperty("--staff-slot");delete el.dataset.staffColHidden}
   }
   for(const row of Array.from(table.tBodies[0]?.rows||[])){const id=Number(row.dataset.clientId);if(Number.isSafeInteger(id)&&id>0&&!row.style.getPropertyValue("--staff-row-h"))row.style.setProperty("--staff-row-h",String(Math.round((id*137.508)%360)))}
   if(!media.matches){if(heads.current.size){heads.current.clear();setEpoch(e=>e+1)}return;}
   const flat=table.dataset.flatLedger==="true";
   const base=(existingGrid?Array.from(heads.current.values()):Array.from(table.tHead.rows[0].cells)).map(th=>({th,key:columnKey(th),label:(th.querySelector("summary")?.textContent||Array.from(th.childNodes).filter(n=>!(n instanceof Element&&n.classList.contains("staff-head-tools"))).map(n=>n.textContent).join("")||translate.current("Select")).replace(/[↕↑↓]/g,"").trim(),box:existingGrid?null:th.getBoundingClientRect()})).filter(x=>x.key&&(existingGrid||(x.box?.width??0)>.5)).sort((a,b)=>flat?ledgerOrder.indexOf(a.key)-ledgerOrder.indexOf(b.key):(a.box?.x??0)-(b.box?.x??0));
   const nextHeads=new Map(base.map(x=>[x.key,x.th] as const));if(nextHeads.size!==heads.current.size||base.some(x=>heads.current.get(x.key)!==x.th)){heads.current=nextHeads;setEpoch(e=>e+1)}
   const ids=base.map(c=>c.key),known=new Set(ids);const seq=[...prefs.order.filter(k=>known.has(k)),...ids.filter(k=>!prefs.order.includes(k))];
   const listCols=seq.map(key=>({key,label:flat&&key==="control"?"M.Status":flat&&key==="status"?"B.Status":base.find(x=>x.key===key)!.label}));const signature=JSON.stringify(listCols);if(lastColumnSignature.current!==signature){lastColumnSignature.current=signature;setColumns(listCols)}
   let visible=seq.filter(k=>!prefs.hidden.includes(k));if(!visible.length)visible=seq;
   if(!visible.length){table.style.removeProperty("--staff-grid-min");table.style.removeProperty("--staff-grid-template");return;}
   table.toggleAttribute("data-dense-ledger",flat&&visible.length>=15);
   const template=visible.map(k=>prefs.widths[k]?clamp(prefs.widths[k],k)+"px":weight(k)).join(" ");
   if(table.style.getPropertyValue("--staff-grid-template")!==template)table.style.setProperty("--staff-grid-template",template);
   if(table.dataset.personalGrid!=="true")table.dataset.personalGrid="true";
   const gridMin=gridMinimum(visible,prefs.widths);
   if(table.style.getPropertyValue("--staff-grid-min")!==gridMin)table.style.setProperty("--staff-grid-min",gridMin);
   const firstData=visible.find(k=>k!=="select");
   table.style.setProperty("--staff-sticky-offset",visible[0]==="select"?(prefs.widths.select?clamp(prefs.widths.select,"select"):preferredWidth("select"))+"px":"0px");
   const slots=new Map(visible.map((key,i)=>[key,i+1]));
   for(const row of Array.from(table.rows)){
    if(row.dataset.refExpanded==="true"||row.cells.length===1&&row.cells[0].colSpan>1)continue;
    for(const el of Array.from(row.cells)){
     const key=columnKey(el);if(!known.has(key))continue;
     if(el.dataset.staffCol!==key)el.dataset.staffCol=key;
     el.toggleAttribute("data-staff-first",key===firstData);
     el.toggleAttribute("data-staff-pinned",key===firstData||key==="select"&&visible[0]==="select");
     const slot=slots.get(key);
     if(slot){
      if(el.style.getPropertyValue("--staff-slot")!==String(slot))el.style.setProperty("--staff-slot",String(slot));
      if(el.hasAttribute("data-staff-col-hidden"))delete el.dataset.staffColHidden;
     }else{
      if(!el.hasAttribute("data-staff-col-hidden"))el.dataset.staffColHidden="true";
     }
    }
   }
  };
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;render()})};
  // Commit new slots before paint, including rows inserted during revalidation.
  // MutationObserver also handles descendant-only updates (column preferences)
  // in the microtask before rendering; resize is the only frame-deferred work.
  syncGrid.current=render;
  const mo=new MutationObserver(list=>{if(list.some(m=>m.type==="attributes"||Array.from(m.addedNodes).concat(Array.from(m.removedNodes)).some(n=>n instanceof Element&&(/^(TABLE|TR|TH|TD|THEAD|TBODY|STYLE)$/.test(n.tagName)||!!n.querySelector("table")))))render()});
  mo.observe(section,{childList:true,subtree:true,attributes:true,attributeFilter:["data-ref-expanded","data-column-visibility"]});section.addEventListener("change",schedule);window.addEventListener("resize",schedule);
  return()=>{syncGrid.current=null;mo.disconnect();section.removeEventListener("change",schedule);window.removeEventListener("resize",schedule);cancelAnimationFrame(frame)};
 },[prefs,tableId,language]);
 // React layout effects run after the DOM commit, before the browser paints.
 // A router revalidation must not wait for requestAnimationFrame to position
 // newly mounted cells; unchanged rows retain their existing grid slots.
 useLayoutEffect(()=>{syncGrid.current?.()});
 const sortAlias=(k:string)=>k.startsWith("ledger-")?(k==="ledger-vat"?"":k.slice(7)):k==="payment"&&list==="billing"?"due":sortKeys[k];
 const headerTools=columns.flatMap(c=>{const th=heads.current.get(c.key);if(!th||c.key==="select"||c.key==="actions"||prefs.hidden.includes(c.key))return [];const alias=sortAlias(c.key),canSort=alias&&(!allowedSort||allowedSort[alias]),current=canSort&&params.sort===alias&&(!params.column||params.column===c.key),dir=current&&params.dir==="asc"?"desc":"asc";
 const description=t("Sort")+" · "+c.label;
 if(current)th.setAttribute("aria-sort",params.dir==="asc"?"ascending":"descending");else th.removeAttribute("aria-sort");
 return [createPortal(<span className="staff-head-tools">{canSort&&<button type="button" className="staff-sort" aria-label={description} data-sort-key={alias} title={description} onClick={e=>{e.stopPropagation();updateQuery({sort:alias,dir,sort_column:c.key})}}><b aria-hidden="true">↕</b></button>}<span className="staff-width-grip" role="separator" aria-orientation="vertical" aria-label={t("Resize column")+" · "+c.label} title={t("Drag to resize")} tabIndex={0} aria-valuenow={prefs.widths[c.key]||Math.round(th.getBoundingClientRect().width)} aria-valuemin={floor(c.key)} aria-valuemax={600} onKeyDown={e=>{if(e.key==="ArrowRight"||e.key==="ArrowLeft"){e.preventDefault();setWidth(c.key,th.getBoundingClientRect().width+(e.key==="ArrowRight"?12:-12))}}} onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();const grip=e.currentTarget,table=th.closest("table")!,start=e.clientX,initial=th.getBoundingClientRect().width;let width=initial;grip.setPointerCapture(e.pointerId);
 const visible=columns.filter(x=>!prefs.hidden.includes(x.key));const previous=table.style.getPropertyValue("--staff-grid-template"),previousMin=table.style.getPropertyValue("--staff-grid-min");
 const move=(event:PointerEvent)=>{width=clamp(initial+event.clientX-start,c.key);
 table.style.setProperty("--staff-grid-min",gridMinimum(visible.map(x=>x.key),{...prefs.widths,[c.key]:width}));
 table.style.setProperty("--staff-grid-template",visible.map(x=>x.key===c.key?width+"px":prefs.widths[x.key]?clamp(prefs.widths[x.key],x.key)+"px":weight(x.key)).join(" "))};
 const finish=(event:PointerEvent)=>{grip.removeEventListener("pointermove",move);grip.removeEventListener("pointerup",finish);grip.removeEventListener("pointercancel",finish);if(event.type==="pointercancel"){table.style.setProperty("--staff-grid-template",previous);table.style.setProperty("--staff-grid-min",previousMin)}else setWidth(c.key,width)};
 grip.addEventListener("pointermove",move);grip.addEventListener("pointerup",finish);grip.addEventListener("pointercancel",finish)}}/></span>,th,c.key+"-head")]});
 const configuring=useLocalSettingsControls();
 const save=(v:Prefs)=>{setPrefs(v);try{if(storeKey){localStorage.setItem(storeKey,JSON.stringify(v));window.dispatchEvent(new Event(profileEvent));}}catch{/* Local settings are optional. */}};
 const move=(from:string,to:string)=>{const order=columns.map(c=>c.key),a=order.indexOf(from),b=order.indexOf(to);if(a<0||b<0||a===b)return;order.splice(a,1);order.splice(b,0,from);save({...prefs,order})};
 return <div className="staff-list-tools" ref={root} data-head-generation={epoch} data-menu-key={list+"-table-controls"}>{headerTools}<strong>{t(title)}</strong>{selectionAction}<div>
 <label>{t("Show")} <select aria-label={t("Show entries")} value={String(limit)} onChange={e=>{updateQuery({limit:e.target.value})}}>{(list==="monitoring"?[10,25,50,100]:[10,25,50,100,250,500,1000,"all"]).map(n=><option key={n} value={String(n)}>{n==="all"?t("All"):n}</option>)}</select> {t("entries")}</label>
 {configuring&&<details className="staff-col-settings" ref={menu.ref}><summary>{t("Columns")}</summary><div className="staff-col-panel"><b>{t("Column order")}</b><small>{t("Drag a column or use the arrows.")}</small>{prefs.hidden.length>0&&<button type="button" onClick={()=>save({...prefs,hidden:[]})}>{t("Show all columns")}</button>}<ol>{columns.map((c,i)=><li key={c.key} data-col-choice={c.key} draggable onDragStart={e=>{drag.current=c.key;e.dataTransfer.setData("text/plain",c.key);e.dataTransfer.effectAllowed="move"}} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();move(drag.current,c.key);drag.current=""}}><span aria-hidden="true">⠿</span><label><input type="checkbox" checked={!prefs.hidden.includes(c.key)} disabled={!prefs.hidden.includes(c.key)&&columns.filter(x=>!prefs.hidden.includes(x.key)).length<=1} onChange={e=>save({...prefs,hidden:e.target.checked?prefs.hidden.filter(x=>x!==c.key):[...prefs.hidden,c.key]})}/>{c.label}</label><input type="number" aria-label={t("Column width")+" · "+c.label} min={floor(c.key)} max={600} key={c.key+"-"+(prefs.widths[c.key]||"auto")} placeholder={t("Auto")} defaultValue={prefs.widths[c.key]||""} onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur()}} onBlur={e=>{const n=e.target.valueAsNumber;if(Number.isFinite(n))setWidth(c.key,n);else if(prefs.widths[c.key]){const widths={...prefs.widths};delete widths[c.key];save({...prefs,widths})}}}/><button type="button" aria-label={t("Move left")+" · "+c.label} disabled={!i} onClick={()=>move(c.key,columns[i-1].key)}>←</button><button type="button" aria-label={t("Move right")+" · "+c.label} disabled={i===columns.length-1} onClick={()=>move(c.key,columns[i+1].key)}>→</button></li>)}</ol>{destinations.length>0&&<fieldset className="staff-combine"><legend>{t("Information in one column")}</legend><label>{t("Column")}<select aria-label={t("Destination column")} value={dest} onChange={e=>setDestChoice(e.target.value)}>{destinations.map(f=><option key={f.key} value={f.key}>{f.label}</option>)}</select></label>
 <div className="staff-extra-options" role="group" aria-label={t("Extra information")}>
  {availableSources.map(field=><label key={field.key}><input type="checkbox" value={field.key}
   checked={selected.includes(field.key)} onChange={e=>setChoices(e.target.checked?[...selected,field.key]:selected.filter(k=>k!==field.key))}/>{field.label}</label>)}
 </div>
 <button type="button" data-menu-key={list+"-add-information"} disabled={!selected.length||!dest}
  onClick={()=>{updateGroups({...groups,[dest]:[...(groups[dest]||[]),...selected]});setChoices([])}}>
  {t("Add information")}{selected.length>0&&<span aria-hidden="true"> ({selected.length})</span>}
 </button>
 <div className="staff-combined-fields">{(groups[dest]||[]).map(id=>{const f=sources.find(s=>s.key===id);return f&&<button key={id} type="button" aria-label={t("Remove information")+" · "+f.label} onClick={()=>updateGroups({...groups,[dest]:groups[dest].filter(k=>k!==id)})}>{f.label} ×</button>})}</div></fieldset>}<button type="button" onClick={()=>{save(empty());updateGroups({})}}>{t("Restore default")}</button><button type="button" onClick={()=>menu.close(true)}>{t("Save")}</button></div></details>}</div></div>
}
