import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFetcher, useLocation } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { PackageForm, type ConfigChoice, type VasChoice } from "./PackageForm";
import type { UiSection } from "../lib/ui-types";
import type { NetworkPolicy } from "../lib/package-network";

const PermissionContext = createContext({allowed:false,zoneId:"",subZoneId:""});
export function ClientQuickAddProvider({allowed,zoneId="",subZoneId="",children}:{allowed:boolean;zoneId?:string;subZoneId?:string;children:ReactNode}) {
  return <PermissionContext.Provider value={{allowed,zoneId,subZoneId}}>{children}</PermissionContext.Provider>;
}
const titles = {zone:"Zone",sub_zone:"Sub Zone",box_id:"Box",package_id:"Package",client_type:"Client Type"} as const;
type Kind = keyof typeof titles;
type PackageData = {canManageVat?:boolean;vatPolicy?:boolean;vatExempt?:boolean;vatPreset?:import("../lib/billing-discount").VatPolicy|null;packagePolicy:NetworkPolicy|null;extensionSections:UiSection[];extensionValues:Record<number,Record<string,unknown>>;routers:any[];profiles:any[];clientTypes:ConfigChoice[];vasServices:VasChoice[]|null};

export function ClientQuickAddButton({field}:{field:string}) {
  const {allowed,zoneId,subZoneId}=useContext(PermissionContext);
  const {t}=useUiLanguage();
  const [open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  if(!allowed || !Object.hasOwn(titles,field))return null;
  const kind=field as Kind;
  const parentId=kind==="sub_zone"?zoneId:kind==="box_id"?subZoneId:"";
  const needsParent=kind==="sub_zone"||kind==="box_id";
  return <><button ref={trigger} type="button" className="client-quick-add-button" aria-label={`${t("Add")} ${t(titles[kind])}`} disabled={needsParent&&!parentId} onClick={event=>{event.preventDefault();event.stopPropagation();setOpen(true);}}>＋ {t(titles[kind])}</button>{open&&createPortal(<ClientQuickAddDialog kind={kind} parentId={parentId} onClose={()=>{setOpen(false);requestAnimationFrame(()=>trigger.current?.focus());}}/>,document.body)}</>;
}
function ClientQuickAddDialog({kind,parentId,onClose}:{kind:Kind;parentId:string;onClose:()=>void}){
  const {t}=useUiLanguage();
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useId();
  const [packageBusy,setPackageBusy]=useState(false);
  const load=useFetcher<PackageData>();
  const save=useFetcher<{ok?:boolean;saved?:boolean;error?:string}>();
  const submitted=useRef(false);
  const [locked,setLocked]=useState(false);
  const location=useLocation();
  const localLocation=kind==="sub_zone"||kind==="box_id";
  const observedBusy=useRef(false);
  const previousData=useRef<typeof save.data>(undefined);
  const action=localLocation?location.pathname:kind==="zone"?"/configuration/zone":kind==="client_type"?"/configuration/client-type":"/configuration/package";
  const busy=locked||packageBusy||save.state!=="idle";
  useEffect(()=>{
    const el=dialog.current;
    if(el&&!el.open)el.showModal();
    return ()=>{if(el?.open)el.close();};
  },[]);
  useEffect(()=>{if(kind==="package_id")load.load(action);},[kind,action]);
  useEffect(()=>{
    if(!submitted.current)return;
    if(save.state!=="idle"){observedBusy.current=true;return;}
    if(!observedBusy.current&&save.data===previousData.current)return;
    submitted.current=false;observedBusy.current=false;setLocked(false);
    if(save.data?.ok||save.data?.saved||(!save.data&&localLocation))onClose();
  },[save.state,save.data,onClose,localLocation]);
  return <dialog ref={dialog} className="client-quick-add-dialog" aria-labelledby={heading} onCancel={event=>{event.preventDefault();if(!busy)onClose();}} onClick={event=>event.stopPropagation()} onChange={event=>event.stopPropagation()}>
    <header><h2 id={heading}>{t("Add")} {t(titles[kind])}</h2><button type="button" aria-label={t("Close")} disabled={busy} onClick={onClose}>×</button></header>
    <div className="client-quick-add-body">
      {kind==="package_id" ? load.data ? <PackageForm canManageVat={load.data.canManageVat} vatPolicy={load.data.vatPolicy} vatExempt={load.data.vatExempt} vatPreset={load.data.vatPreset} routers={load.data.routers} profiles={load.data.profiles} clientTypes={load.data.clientTypes} vasServices={load.data.vasServices} packagePolicy={load.data.packagePolicy} extensionSections={load.data.extensionSections} extensionValues={load.data.extensionValues} action={action} onSaved={onClose} stopSubmitPropagation onBusyChange={setPackageBusy}/> : <p role="status">{t("Loading...")}</p> :
      <save.Form method="post" action={action} onSubmit={event=>{event.stopPropagation();if(busy||submitted.current){event.preventDefault();return;}previousData.current=save.data;submitted.current=true;setLocked(true);}}>
        <input type="hidden" name="intent" value={localLocation?"quick-add-location":"create"}/>{localLocation?<><input type="hidden" name="category" value={kind==="sub_zone"?"sub-zone":"box"}/><input type="hidden" name="parent_id" value={parentId}/></>:<input type="hidden" name="status" value="active"/>}
        <label><span>{t(titles[kind])} <em aria-hidden="true">*</em></span><input autoFocus required name={localLocation?"location_name":"name"} maxLength={120}/></label>
        {kind==="client_type"&&<label>{t("Code")}<input name="code" maxLength={60}/></label>}
        {!localLocation&&<label>{t("Details")}<textarea name="description" maxLength={500} rows={3}/></label>}
        {save.data?.error&&!busy&&<p role="alert">{save.data.error}</p>}
        <footer><button type="button" disabled={busy} onClick={onClose}>{t("Close")}</button><button type="submit" disabled={busy} className="client-quick-save">{busy?t("Saving…"):t("Save")}</button></footer>
      </save.Form>}
    </div>
  </dialog>;
}
