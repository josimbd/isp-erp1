import {useEffect,useState} from "react";
import {RoleAccessEditor,type AccessRole} from "./RoleAccessEditor";
import {emptyDraft,type AccessAction,type AccessPage,type Draft,type RoleLimits} from "../lib/role-access";

type Workspace={roles:AccessRole[];pages:AccessPage[];actions:AccessAction[];granted:Record<string,string[]>;limits:RoleLimits[];labels:Record<string,string>};

/** Role Permissions tab. Loads the full catalog from the server, so every new menu or option appears here on its own. */
export function RoleAccessPanel({roleKey,onRole,onNotice,onDirty}:{roleKey:string;onRole:(key:string)=>void;onNotice:(text:string)=>void;onDirty:(dirty:boolean)=>void}){
 const [data,setData]=useState<Workspace|null>(null),[draft,setDraft]=useState<Draft>(emptyDraft()),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function load(){
  const r=await fetch("/api/roles/permissions?view=workspace",{credentials:"same-origin",cache:"no-store"});
  const body=await r.json().catch(()=>({})) as any;
  if(!r.ok||!body.success){setError(body.error||"Could not load roles");return;}
  setError("");setData(body);
 }
 useEffect(()=>{void load();},[]);
 const dirty=[draft.actions,draft.levels,draft.rights].some(part=>Object.keys(part).length>0);
 useEffect(()=>{onDirty(dirty);return()=>onDirty(false);},[dirty]);
 async function save(payload:Record<string,unknown>){
  setBusy(true);setError("");
  try{
   const r=await fetch("/api/roles/permissions",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const body=await r.json().catch(()=>({})) as any;
   if(!r.ok||!body.success)throw Error(body.error||"Permissions could not be saved");
   setDraft(emptyDraft());onNotice(body.message||"Saved");await load();
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 }
 if(!data)return <p role="status">{error||"Loading…"}</p>;
 return <>
  {error&&<p role="alert">{error}</p>}
  <RoleAccessEditor roles={data.roles} pages={data.pages} actions={data.actions} granted={data.granted} limits={data.limits} labels={data.labels}
   roleKey={roleKey} onRole={key=>{setDraft(emptyDraft());onRole(key);}} draft={draft} onDraft={setDraft} busy={busy} onSave={save}/>
 </>;
}
