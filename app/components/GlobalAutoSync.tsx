import {useCallback,useEffect,useRef,useState,type ReactNode} from "react";
import {useFetchers,useLocation,useNavigation,useRevalidator} from "react-router";
import {AutoSyncContext,normalizeSyncPrefs,syncIntervals,syncPolicy,type SyncPrefs,type SyncStatus,type SyncInterval} from "../lib/staff-auto-sync";
import {useStaffListRefresh} from "./use-staff-list-refresh";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/staff-auto-sync.css";

function FallbackRefresh({revision}:{revision:unknown}){
 const revalidator=useRevalidator(),navigation=useNavigation();
 useStaffListRefresh({revalidator,navigation,root:".j-content",revision,fallback:true});
 return null;
}
export function GlobalAutoSync({owner,allowed,revision,children}:{owner:string|null;allowed:boolean;revision:unknown;children:ReactNode}){
 const location=useLocation(),fetchers=useFetchers(),navigation=useNavigation(),{language}=useUiLanguage();
 const tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const storageKey=owner?"jupiter-staff-sync:v1:"+encodeURIComponent(owner):null;
 const policy=allowed&&owner?syncPolicy(location.pathname,location.search):null;
 const key=JSON.stringify([owner,location.pathname,location.search]);
 const current=useRef(key);current.current=key;
 const [saved,setSaved]=useState<{key:string;value:SyncPrefs}|null>(null);
 const [requested,setRequested]=useState<{key:string;value:number}>({key,value:0});
 const [receipt,setReceipt]=useState<{key:string;value:SyncStatus}|null>(null);
 const [notice,setNotice]=useState<{key:string;failed:boolean}|null>(null);
 useEffect(()=>{
  if(!storageKey)return;
  const read=()=>{let raw:unknown;try{raw=JSON.parse(localStorage.getItem(storageKey)||"null");}catch{}setSaved({key:storageKey,value:normalizeSyncPrefs(raw)});};
  read();
  const change=(event:StorageEvent)=>{if(event.key===storageKey)read();};
  window.addEventListener("storage",change);return()=>window.removeEventListener("storage",change);
 },[storageKey]);
 const update=useCallback((route:string,status:SyncStatus)=>{
  if(current.current!==route)return;
  setReceipt({key:route,value:status});
  if(status.manual&&(status.phase==="success"||status.phase==="failed"))setNotice({key:route,failed:status.phase==="failed"});
 },[]);
 useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(null),8000);return()=>window.clearTimeout(timer);},[notice]);
 const prefs=saved?.key===storageKey?saved?.value:undefined,ready=!!prefs;
 const enabled=!!policy&&prefs?.enabled!==false&&prefs?.modules[policy.module]?.enabled!==false;
 const seconds=policy?(prefs?.modules[policy.module]?.seconds??policy.seconds):60;
 const busy=navigation.state!=="idle"||fetchers.some(f=>f.state!=="idle"),status=receipt?.key===key?receipt.value:null;
 const persist=(value:SyncPrefs)=>{if(!storageKey)return;setSaved({key:storageKey,value});try{localStorage.setItem(storageKey,JSON.stringify(value));}catch{}};
 const labels={inactive:tr("Unavailable","অনুপলব্ধ"),ready:tr("Ready","প্রস্তুত"),syncing:tr("Syncing…","সিঙ্ক হচ্ছে…"),deferred:tr("Waiting for your work","আপনার কাজ শেষ হওয়ার অপেক্ষায়"),success:tr("Up to date","হালনাগাদ"),failed:tr("Stale data · Refresh failed","পুরোনো তথ্য · রিফ্রেশ হয়নি")};
 const path=location.pathname.replace(/\/$/,"")||"/";
 const nativeMenu=path==="/customers"||path==="/billing/list"||(path==="/network/online-clients"&&new URLSearchParams(location.search).get("view")!=="network");
 const controls=policy&&prefs&&policy.module!=="dashboard"&&status?.phase!=="inactive"&&(policy.module!=="sms"||status)?<div className="staff-auto-sync-settings" data-auto-sync-panel="">
   <span role="status" data-sync-phase={status?.phase??"ready"}><strong>{tr("Auto Sync","অটো সিঙ্ক")}: {enabled?"ON":"OFF"}</strong> · {labels[status?.phase??"ready"]}{status?.last&&<> · {new Date(status.last).toLocaleTimeString(language==="bn"?"bn-BD":"en-BD",{timeZone:"Asia/Dhaka",hour:"2-digit",minute:"2-digit"})}</>}</span>
   <label><input type="checkbox" checked={prefs.enabled} onChange={e=>persist({...prefs,enabled:e.target.checked})}/>{tr("Global Auto Sync","সব তালিকায় অটো সিঙ্ক")}</label>
   <label><input type="checkbox" checked={prefs.modules[policy.module]?.enabled!==false} onChange={e=>persist({...prefs,modules:{...prefs.modules,[policy.module]:{enabled:e.target.checked,seconds}}})}/>{tr("Current module","বর্তমান মডিউল")}</label>
   <label>{tr("Interval (seconds)","বিরতি (সেকেন্ড)")} <select value={seconds} onChange={e=>persist({...prefs,modules:{...prefs.modules,[policy.module]:{enabled:prefs.modules[policy.module]?.enabled!==false,seconds:Number(e.target.value) as SyncInterval}}})}>{syncIntervals.map(n=><option key={n} value={n}>{n}</option>)}</select></label>
   <button type="button" disabled={status?.phase==="syncing"||status?.phase==="deferred"} onClick={e=>{const menu=e.currentTarget.closest("details");if(menu){menu.open=false;menu.querySelector("summary")?.focus({preventScroll:true});}setRequested(old=>({key,value:old.key===key?old.value+1:1}));}}>{tr("Refresh","রিফ্রেশ")}</button>
   <small>{tr("Settings apply to this staff browser. Existing server jobs are unchanged.","এই স্টাফের ব্রাউজারে সেটিংস প্রযোজ্য। সার্ভারের আগের কাজ অপরিবর্তিত।")}</small>
 </div>:null;
 return <AutoSyncContext.Provider value={{key,policy,ready,enabled,interval:seconds*1000,busy,manual:requested.key===key?requested.value:0,update,menu:nativeMenu?controls:null}}>
  {!nativeMenu&&controls&&<div className="staff-auto-sync-fallback"><details key={key} className="roster-page-more staff-auto-sync-more" onKeyDown={e=>{if(e.key==="Escape"&&e.currentTarget.open){e.currentTarget.open=false;e.currentTarget.querySelector("summary")?.focus();e.stopPropagation();}}}><summary aria-label={tr("Sync settings","সিঙ্ক সেটিংস")} title={tr("Sync settings","সিঙ্ক সেটিংস")}>⋯</summary>{controls}</details></div>}
  {notice?.key===key&&<div className="connection-sync-toast" role={notice.failed?"alert":"status"}>{notice.failed?tr("Refresh failed. Try again.","রিফ্রেশ হয়নি। আবার চেষ্টা করুন।"):tr("List refreshed","তালিকা হালনাগাদ হয়েছে")} <button type="button" aria-label={tr("Close","বন্ধ করুন")} onClick={()=>setNotice(null)}>×</button></div>}
  <FallbackRefresh revision={revision}/>{children}
 </AutoSyncContext.Provider>;
}
