import {useUiLanguage} from "../lib/use-ui-language";
import {useEffect,useId,useRef,useState} from "react";

type State={configured:boolean;reason:string;expected_version:string|null;collector_sources:string[];linked_device_id:number|null;settings_href:string;
 profile:{source:"router"|"nms";name:string;device_id:number|null;host:string;port:number;version:"v2c"|"v3";access:"private"|"dst_nat";revision:string}|null};
type Props={routerId:number;compact?:boolean;onAvailabilityChange?:(ready:boolean)=>void;onSkipSnmp?:()=>void};
export default function RouterSnmpInstallSettings(props:Props){
 return <SnmpInstallSettings key={props.routerId} {...props}/>;
}
function SnmpInstallSettings({routerId,compact=false,onAvailabilityChange,onSkipSnmp}:Props){
  const {t}=useUiLanguage();
 const [state,setState]=useState<State|null>(null),[sources,setSources]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const [refresh,setRefresh]=useState(0),fieldId=useId();
 const sequence=useRef(0);
 const endpoint="/api/mikrotik/routers/"+routerId+"/snmp-install";
 const edited=sources.split(/[\n,]/).map(s=>s.trim()).filter(Boolean).join("\n");
 const available=!!state?.configured&&!!state.profile&&!busy&&edited===state.collector_sources.join("\n");
 useEffect(()=>{
  onAvailabilityChange?.(available);
 },[available,state,sources,busy,onAvailabilityChange]);
 useEffect(()=>{
  const controller=new AbortController(),current=++sequence.current;setState(null);setNotice("");setSources("");setBusy(false);
  void fetch(endpoint,{credentials:"same-origin",cache:"no-store",signal:controller.signal}).then(async r=>{
   const value=await r.json() as State&{error?:string};
   if(!r.ok||!Array.isArray(value.collector_sources)||typeof value.configured!=="boolean")throw Error(value.error||"SNMP installer settings unavailable.");
   if(!controller.signal.aborted&&sequence.current===current){setState(value);setSources(value.collector_sources.join("\n"));}
  }).catch(e=>{if(!controller.signal.aborted&&sequence.current===current)setNotice(e instanceof Error?e.message:"SNMP installer settings unavailable.");});
  return()=>{controller.abort();++sequence.current;};
 },[endpoint,refresh]);
 function reload(){++sequence.current;onAvailabilityChange?.(false);setState(null);setNotice("");setRefresh(v=>v+1)}
 async function save(enabled:boolean){
  if(!state?.profile||busy)return;const current=sequence.current;onAvailabilityChange?.(false);setBusy(true);setNotice("");
  try{
   const r=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled,expected_version:state.expected_version,profile_revision:state.profile.revision,collector_sources:sources.split(/[\n,]/).map(s=>s.trim()).filter(Boolean)})});
   const value=await r.json() as State&{error?:string;message?:string};
   if(!r.ok||!Array.isArray(value.collector_sources)||typeof value.configured!=="boolean")throw Error(value.error||"SNMP source settings could not be saved.");
   if(current===sequence.current){setState(value);setSources(value.collector_sources.join("\n"));setNotice(value.message||"SNMP source restriction saved.");}
  }catch(e){if(current===sequence.current){
   const message=e instanceof Error?e.message:"SNMP source settings could not be saved.";
   setNotice(message);setState(previous=>previous?{...previous,configured:false,reason:message}:null);
  }}finally{if(current===sequence.current)setBusy(false)}
 }
 const profileDetails=state?.profile&&<dl style={{display:"grid",gridTemplateColumns:"minmax(7rem,1fr) minmax(0,2fr)",gap:6}}>
  <dt>{t("Saved device")}</dt><dd style={{margin:0,overflowWrap:"anywhere"}}>{state.profile.name}</dd>
  <dt>{t("Protocol / path")}</dt><dd style={{margin:0}}>{state.profile.version==="v3"?"SNMPv3 authPriv":"SNMPv2c"} · {state.profile.access==="private"?t("Private / VPN / LAN"):t("Public DST-NAT")}</dd>
  <dt>{t("Collector target")}</dt><dd style={{margin:0,overflowWrap:"anywhere"}}>{state.profile.host}:{state.profile.port}</dd>
 </dl>;
 const sourceForm=state?.profile&&<form onSubmit={e=>{e.preventDefault();void save(true)}}><fieldset disabled={busy} style={{border:0,padding:0,marginTop:12}}>
  <label htmlFor={fieldId}>{t("Allowed collector source IPv4 CIDRs")}</label>
  <textarea id={fieldId} name="router_snmp_collector_sources" value={sources} onChange={e=>{onAvailabilityChange?.(false);setSources(e.target.value)}} required rows={2} maxLength={768} autoComplete="off" spellCheck={false} style={{display:"block",width:"100%",boxSizing:"border-box",resize:"vertical",padding:8,color:"inherit",background:"var(--erp-card,#fff)",border:"1px solid var(--erp-border,#d5e0e8)",borderRadius:6}}/>
  <small>{state.profile.access==="private"?t("Enter the approved private or VPN source network, one CIDR per line. Use /32 for a single collector."):t("Enter each collector's public source IPv4 with /32, one per line. SNMPv3 authPriv is required.")}</small>
  <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="submit">{busy?t("Saving…"):t("Save collector sources")}</button>{state.configured&&!compact&&<button type="button" onClick={()=>void save(false)}>{t("Exclude SNMP from future installers")}</button>}</div>
 </fieldset></form>;
 const protectionNote=<p>{t("When SNMP is off, untouched factory-default public read access is disabled before activation. Customized communities are preserved; an unreviewed accessible community stops installation before changes. Router NAT and firewall settings remain operator-managed.")}</p>;
 const configureLink=<a href={state?.settings_href||"/network/nms"}>{compact?t("Configure SNMP"):t("Open the saved device SNMP connection settings")}</a>;
 const pollingLink=state?.configured&&<a href={"/network/olt-switch?device=router:"+routerId}>{t("Configure Oracle polling and verify a live read")}</a>;
 const reloadButton=<button type="button" disabled={busy} onClick={reload}>{t("Reload settings")}</button>;
 return <section data-section-key="router-snmp-install" data-ui-key="router-snmp-install" style={{border:"1px solid var(--erp-border,#d5e0e8)",borderRadius:8,padding:12,marginTop:12,color:"var(--erp-text,#203348)",background:"var(--erp-card,#fff)"}}>
  <h3>{compact?t("Read-only SNMP"):t("SNMP in the one-line installer")}</h3>
  {!compact&&<p>{t("The installer uses this router's saved read-only profile and collector source addresses. Oracle connectivity is verified after installation.")}</p>}
  <p role="status">{!state?t(notice)||t("Checking saved SNMP settings…"):busy?t("Saving SNMP settings…"):available&&compact?
    (state.profile?.version==="v3"?"SNMPv3 authPriv":"SNMPv2c")+" · "+(state.profile?.access==="private"?t("Private / VPN / LAN"):t("Public DST-NAT"))+" · "+state.collector_sources.length+" "+t("collector source(s) saved"):
    state.configured&&edited!==state.collector_sources.join("\n")?t("Save your collector source changes to include SNMP."):state.reason}</p>
  {compact?<>
   {!available&&<div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>{configureLink}{onSkipSnmp&&<button type="button" disabled={busy} onClick={onSkipSnmp}>{t("Continue with PPPoE + Monitoring")}</button>}</div>}
   {state?.profile&&<>{!state.configured&&sourceForm}<details><summary>{t("Advanced SNMP settings")}</summary>{profileDetails}{state.configured&&sourceForm}{protectionNote}{state.configured&&<>{configureLink} · {pollingLink}</>}{available&&reloadButton}</details></>}
   {!available&&reloadButton}
  </>:state&&<>{profileDetails}{configureLink}{pollingLink&&<> · {pollingLink}</>}{sourceForm}{state.profile&&protectionNote}{reloadButton}</>}
  {!compact&&!state&&notice&&reloadButton}
  {state&&notice&&notice!==state.reason&&<p role="status">{notice}</p>}
 </section>;
}
