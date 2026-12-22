import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useUiLanguage } from "../lib/use-ui-language";
import { CustomerFieldMessage } from "./CustomerFieldIssues";
import type { CustomerConnector } from "../lib/customer-onboarding-options.server";

type Rect={left:number;right:number;top:number;bottom:number;width:number};
type View={left:number;top:number;width:number;height:number};
// Body portal coordinates are clamped to the visual viewport. Flip upward
// when that offers more usable space; on tiny viewports use the full available
// viewport instead of placing an unusably short list against the anchor.
export function staffPickerPlacement(anchor:Rect,view:View){
  const edge=8,gap=6,minHeight=180,maxHeight=360;
  const leftLimit=view.left+edge,rightLimit=view.left+view.width-edge;
  const topLimit=view.top+edge,bottomLimit=view.top+view.height-edge;
  const availableWidth=Math.max(1,rightLimit-leftLimit);
  const width=Math.min(availableWidth,Math.max(anchor.width,Math.min(300,availableWidth)));
  const left=Math.min(Math.max(anchor.left,leftLimit),rightLimit-width);
  const below=Math.max(0,bottomLimit-Math.max(anchor.bottom+gap,topLimit));
  const above=Math.max(0,Math.min(anchor.top-gap,bottomLimit)-topLimit);
  const direction=below>=maxHeight||below>=above?"down":"up";
  const available=direction==="down"?below:above;
  if(available<minHeight){
    const height=Math.max(1,Math.min(maxHeight,bottomLimit-topLimit));
    return {left,width,height,top:topLimit,placement:"viewport"};
  }
  const height=Math.min(maxHeight,available);
  const top=direction==="down"?Math.max(anchor.bottom+gap,topLimit):Math.min(anchor.top-gap,bottomLimit)-height;
  return {left,width,height,top,placement:direction};
}

export function EmployeeChoice({name,label,staff,selectLabel,required,initial=[],initialStaffIds=[],preserveUnchanged=false,unresolvedExisting=false}:{
  name:string;label:string;staff:(string|CustomerConnector)[];selectLabel:string;required:boolean;
  initial?:string[];initialStaffIds?:number[];preserveUnchanged?:boolean;unresolvedExisting?:boolean;
}){
  const {t}=useUiLanguage();
  const id=useId();
  const rich=preserveUnchanged||staff.some(person=>typeof person!=="string");
  const options=staff.map(person=>typeof person==="string"
    ? {key:"name:"+person,name:person,id:null,role:"",phone:null}
    : {...person,key:"id:"+person.id});
  const [selected,setSelected]=useState(()=>options.filter(person=>person.id===null?initial.includes(person.name):initialStaffIds.includes(person.id)).map(person=>person.key));
  const [open,setOpen]=useState(false),[dirty,setDirty]=useState(!preserveUnchanged);
  const [replace,setReplace]=useState(!unresolvedExisting),[query,setQuery]=useState("");
  const [position,setPosition]=useState<ReturnType<typeof staffPickerPlacement>|null>(null);
  const [palette,setPalette]=useState<CSSProperties>({});
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null),search=useRef<HTMLInputElement>(null);
  const term=query.trim().toLocaleLowerCase();
  const chosen=options.filter(person=>selected.includes(person.key));
  const chosenNames=chosen.map(person=>person.name);
  const canSelectAll=options.length>0&&options.length<=10&&options.map(person=>person.name).join("; ").length<=150;
  const matches=(person:typeof options[number])=>[person.name,person.role,person.phone||"",person.id??""].join(" ").toLocaleLowerCase().includes(term);
  const close=useCallback((focus=false)=>{setOpen(false);setQuery("");setPosition(null);if(focus)trigger.current?.focus();},[]);
  useEffect(()=>{
    if(!open)return;
    const anchor=trigger.current,doc=anchor?.ownerDocument,win=doc?.defaultView;
    if(!anchor||!doc||!win)return;
    function place(){
      if(!anchor||!win||!doc)return;
      const r=anchor.getBoundingClientRect(),v=win.visualViewport;
      setPosition(staffPickerPlacement(r,{left:v?.offsetLeft??0,top:v?.offsetTop??0,width:v?.width??doc.documentElement.clientWidth,height:v?.height??win.innerHeight}));
      const colors=win.getComputedStyle(anchor);
      setPalette({color:colors.color,"--jos-line":colors.getPropertyValue("--jos-line"),"--jos-paper":colors.getPropertyValue("--jos-paper"),"--jos-ink":colors.getPropertyValue("--jos-ink"),"--jos-action":colors.getPropertyValue("--jos-action"),"--jos-wash":colors.getPropertyValue("--jos-wash")} as CSSProperties);
    }
    function outside(event:MouseEvent){
      if(event.target instanceof Node&&!anchor?.contains(event.target)&&!panel.current?.contains(event.target))close();
    }
    place();
    doc.addEventListener("click",outside);
    win.addEventListener("resize",place);win.addEventListener("scroll",place,true);
    win.visualViewport?.addEventListener("resize",place);win.visualViewport?.addEventListener("scroll",place);
    const observer=typeof ResizeObserver==="undefined"?null:new ResizeObserver(place);observer?.observe(anchor);
    return ()=>{doc.removeEventListener("click",outside);win.removeEventListener("resize",place);win.removeEventListener("scroll",place,true);win.visualViewport?.removeEventListener("resize",place);win.visualViewport?.removeEventListener("scroll",place);observer?.disconnect();};
  },[open,close]);
  useEffect(()=>{if(open&&position)search.current?.focus({preventScroll:true});},[open,!!position]);
  function handleKeys(event:KeyboardEvent){
    if(event.key==="Escape"&&open){event.preventDefault();event.stopPropagation();close(true);}
    if(event.key==="Enter"&&event.target instanceof HTMLInputElement&&event.target.type==="search")event.preventDefault();
  }
  function toggle(person:typeof options[number],checked:boolean){
    setDirty(true);setSelected(current=>checked?[...new Set([...current,person.key])]:current.filter(value=>value!==person.key));
  }
  const committed=replace&&(!preserveUnchanged||dirty);
  return <fieldset className="client-employees" aria-required={required}>
    <legend>{label}{required && <em className="client-required"> *</em>}</legend>
    {!replace?<div className="client-employee-retained"><span>{initial.join("; ")||t("Keep saved value")}</span>
      <small>{t("Saved assignment retained. Replace explicitly to select staff by ID.")}</small>
      <button type="button" onClick={()=>{setReplace(true);setDirty(true);setSelected([]);}}>{t("Replace saved assignment")}</button>
    </div>:<button type="button" ref={trigger} className="client-employee-trigger" aria-label={label} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open?id:undefined} data-validation-field={name} onClick={()=>open?close():setOpen(true)} onKeyDown={handleKeys}>
      <span className="client-employee-trigger-label">{chosen.length?chosen.map(person=><span className="client-employee-chip" key={person.key}>{person.name}{person.id!==null?" · #"+person.id:""}</span>):selectLabel}</span>
      <span aria-hidden="true">▾</span>
    </button>}
    {committed&&<>
      {rich&&<input type="hidden" name={name+"_selection_mode"} value="ids"/>}
      {chosen.map(person=><input type="hidden" key={person.key} name={name} value={person.name}/>)}
      {chosen.filter(person=>person.id!==null).map(person=><input key={person.key} type="hidden" name={name+"_staff_id"} value={person.id!}/>)}
    </>}
    {preserveUnchanged&&unresolvedExisting&&replace&&<button type="button" className="client-employee-cancel" onClick={()=>{close();setReplace(false);setDirty(false);setSelected([]);}}>{t("Keep saved value")}</button>}
    {open&&position&&trigger.current?.ownerDocument.body&&createPortal(
      <div ref={panel} id={id} className="client-employee-panel client-employee-portal" role="dialog" aria-label={label} data-placement={position.placement}
        style={{...palette,position:"fixed",left:position.left,top:position.top,width:position.width,height:position.height}} onKeyDown={handleKeys}>
        <input ref={search} autoComplete="off" type="search" aria-label={t("Search staff")} placeholder={t("Search staff")} value={query} onChange={event=>setQuery(event.currentTarget.value)}/>
        <div className="client-employee-options">
          {!options.some(matches)&&<small>{t("No available employees")}</small>}
          {!term&&canSelectAll&&<label><input type="checkbox" checked={options.every(person=>selected.includes(person.key))}
            onChange={event=>{setDirty(true);setSelected(event.currentTarget.checked?options.map(person=>person.key):[]);}}/>{t("Select All")}</label>}
          {options.map(person=><label key={person.key} hidden={!matches(person)} className="client-employee-option">
            <input type="checkbox" checked={selected.includes(person.key)}
              disabled={!selected.includes(person.key)&&(chosen.length>=10||[...chosenNames,person.name].join("; ").length>150)}
              onChange={event=>toggle(person,event.currentTarget.checked)}/>
            <span><strong>{person.name}</strong>{person.id!==null&&<small>{t(person.role)} · ID {person.id}{person.phone?" · "+person.phone:""}</small>}</span>
          </label>)}
        </div>
        <button type="button" onClick={()=>close(true)}>{t("Done")}</button>
      </div>,trigger.current.ownerDocument.body)}
    <CustomerFieldMessage name={name} value={replace?selected:initial}/>
  </fieldset>;
}

