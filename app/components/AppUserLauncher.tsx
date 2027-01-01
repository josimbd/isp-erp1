import {lazy,Suspense,useRef,useState} from "react";
import {createPortal} from "react-dom";
import type {AppUser} from "./AppUserWizard";
import type {AccessRole} from "./RoleAccessEditor";
import {useUiLanguage} from "../lib/use-ui-language";

const AppUserWizard=lazy(()=>import("./AppUserWizard").then(m=>({default:m.AppUserWizard})));
type Data={users:AppUser[];roles:AccessRole[];selfId:number};

/** Nothing is downloaded or queried until the button is pressed. Pass staffId to manage one employee. */
export default function AppUserLauncher({staffId,onSaved}:{staffId?:number;onSaved?:()=>void}){
 const {t}=useUiLanguage();
 const [data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const button=useRef<HTMLButtonElement>(null);
 async function open(){
  setBusy(true);setError("");
  try{
   const r=await fetch("/api/roles/permissions?view=wizard"+(staffId?"&staff_id="+staffId:""),{credentials:"same-origin",cache:"no-store"});
   const body=await r.json().catch(()=>({})) as Data&{success?:boolean;error?:string};
   if(!r.ok||!body.success)throw Error(body.error||"Could not open App Login");
   const person=staffId?body.users.find(u=>u.id===staffId):undefined;
   if(staffId&&(!person||person.id===body.selfId||["admin","super_admin"].includes(person.role)))throw Error("This account cannot be changed here");
   if(person&&!["active","inactive"].includes(person.employment))throw Error("Rejoin or resume this employee first");
   setData(body);
  }catch(e){setError(e instanceof Error?e.message:"Could not open App Login");}
  finally{setBusy(false);}
 }
 return <>
  <button ref={button} type="button" disabled={busy} onClick={()=>void open()} style={{padding:"8px 14px",borderRadius:8,border:"none",background:"var(--color-primary)",color:"#fff",fontWeight:600,cursor:"pointer"}}>{busy?t("Loading…"):t(staffId?"App Login & Role":"New Staff Access")}</button>
  {error&&<span role="alert" style={{alignSelf:"center",fontSize:12,color:"#a33b35"}}>{t(error)}</span>}
  {/* A form may not sit inside another form, so leave the surrounding one. */}
  {data&&createPortal(<Suspense fallback={null}><AppUserWizard users={data.users} roles={data.roles} selfId={data.selfId} start={staffId?data.users.find(u=>u.id===staffId):undefined} onClose={()=>setData(null)} onDone={()=>onSaved?.()}/></Suspense>,button.current?.closest("form")?.parentElement??document.body)}
 </>;
}
