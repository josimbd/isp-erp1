import {invoiceVatPaisa,type VatPolicy,type PackageVatMode,vatRate} from "../lib/billing-discount";
import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { protocolNames, type NetworkField, type NetworkPolicy } from "../lib/package-network";
import type { UiSection } from "../lib/ui-types";
import { PublishedFields } from "./PublishedFields";
function packageFieldVisible(policy:NetworkPolicy|null,field:NetworkField){return !policy||policy.mode==="package"||policy.fields.includes(field);}
const input:React.CSSProperties={width:"100%",padding:"7px 9px",border:"1px solid #cbd5e1",borderRadius:6,minWidth:0,fontSize:12.5};
const button:React.CSSProperties={padding:"8px 12px",border:0,borderRadius:7,background:"var(--brand-gradient)",color:"#fff",fontSize:12.5,fontWeight:600,cursor:"pointer"};
const compactLabel:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#52677c"};
function PackageMikrotikProfileFields({routers,profiles,defaultRouterId="",defaultProfileName="",showRouter=true,showProfile=true}:{routers:any[];profiles:any[];defaultRouterId?:number|string;defaultProfileName?:string;showRouter?:boolean;showProfile?:boolean}){
 const {t}=useUiLanguage();
 const [routerId,setRouterId]=useState(String(defaultRouterId||""));
 const [profileRows,setProfileRows]=useState<any[]>(profiles.filter((p:any)=>String(p.router_id)===String(defaultRouterId||"")));
 const [profileName,setProfileName]=useState(defaultProfileName);
 const [message,setMessage]=useState("");
 async function sync(){
  if(!routerId){setMessage("Select a router first.");return;}
  setMessage("Syncing from MikroTik...");
  try{
   const body=new FormData();body.set("router_id",routerId);
   const response=await fetch("/api/mikrotik/ppp-profiles",{method:"POST",body});
   const data=await response.json() as any;
   if(!response.ok||!data.success)throw new Error(data.error||"Sync failed");
   const next=(data.profiles||[]).map((p:any)=>({...p,router_id:Number(routerId)}));
   setProfileRows(next);setProfileName("");setMessage(data.source==="router_agent"?"Loaded "+data.count+" profile(s) reported by the connected Router Agent.":"Successfully synced "+data.count+" profile(s).");
  }catch(e){setMessage(e instanceof Error?e.message:"Profile sync failed.");}
 }
 if(!showRouter&&!showProfile)return null;
 return <div style={{display:"grid",gap:7,minWidth:180}}>
  {showRouter&&<select name="mikrotik_router_id" value={routerId} onChange={e=>{setRouterId(e.target.value);setProfileName("");setProfileRows(profiles.filter((p:any)=>String(p.router_id)===e.target.value));setMessage("");}} style={input} aria-label={t("MikroTik Router")}>
   <option value="">{t("Select MikroTik Router")}</option>{routerId&&!routers.some(r=>String(r.id)===routerId)&&<option value={routerId}>{t("Saved router (unavailable)")} #{routerId}</option>}{routers.map((r:any)=><option key={r.id} value={r.id}>{r.name}</option>)}
  </select>}
  {showProfile&&<><select name="mikrotik_profile_name" value={profileName} onChange={e=>setProfileName(e.target.value)} style={input} aria-label={t("MikroTik PPPoE Profile")}>
   <option value="">{t("Select synced PPPoE Profile")}</option>{profileName&&!profileRows.some(p=>(p.profile_name||p.name)===profileName)&&<option value={profileName}>{profileName} ({t("saved; not in current sync")})</option>}{profileRows.map((p:any)=><option key={p.profile_name||p.name} value={p.profile_name||p.name}>{p.profile_name||p.name}{p.rate_limit?" — "+p.rate_limit:""}</option>)}
  </select>
  <button type="button" onClick={sync} style={{...button,whiteSpace:"nowrap"}}>{t("Sync PPPoE Profiles")}</button>
  {message&&<small style={{color:message.startsWith("Successfully")||message.startsWith("Loaded")?"#15803d":"#64748b"}}>{message}</small>}</>}
 </div>;
}

export type PackageRecord={vat_percent?:number;vat_mode?:PackageVatMode|null;vat_exempt?:number|null;vas_mode?:string|null;client_form_mode:"package"|"selectable"|null;network_protocol:string|null;pppoe_server:string|null;ip_pool:string|null;operational_id:number;name:string;speed_mbps:number;bandwidth_allocation_mb:number|null;price:number;duration_days:number;description:string|null;client_type_id:number|null;client_type_name:string|null;display_on_profile:number;mikrotik_router_id:number|null;mikrotik_profile_name:string|null;status:string;vas_services:any[]};
export type ConfigChoice={id:number;name:string};
export type VasChoice={id:number;name:string;price:number;billing_cycle:string;is_active:number};


export function PackageForm({item,routers,profiles,clientTypes,vasServices,onSaved,packagePolicy,extensionSections,extensionValues,action,stopSubmitPropagation=false,onBusyChange,canManageVat=true,vatPolicy=false,vatPreset=null,vatExempt=false}:{canManageVat?:boolean;vatPolicy?:boolean;vatPreset?:VatPolicy|null;vatExempt?:boolean;item?:PackageRecord|null;routers:any[];profiles:any[];clientTypes:ConfigChoice[];vasServices:VasChoice[]|null;onSaved:(message:string,packageId?:number)=>void;packagePolicy:NetworkPolicy|null;extensionSections:UiSection[];extensionValues:Record<number,Record<string,unknown>>;action?:string;stopSubmitPropagation?:boolean;onBusyChange?:(busy:boolean)=>void}){
 const {t}=useUiLanguage();
 const fetcher=useFetcher<{ok?:boolean;error?:string;message?:string;packageId?:number}>();
 const submitted=useRef(false);
 const [clientError,setClientError]=useState<string|null>(null);
 const [protocol,setProtocol]=useState(item?.network_protocol??"");
 const [price,setPrice]=useState(String(item?.price??""));
 const [rate,setRate]=useState(String(item?.vat_percent??(vatPolicy?vatPreset?.rate:0)??0));
 const [mode,setMode]=useState<PackageVatMode>(vatExempt&&item?.vat_exempt===1?"none":item?.vat_mode??(item?"excluded":vatPreset?.mode??"excluded"));
 const exempt=mode==="none";
 let preview:ReturnType<typeof invoiceVatPaisa>|null=null;
 if(price&&Number.isFinite(Number(price))&&Number(price)>=0)try{preview=invoiceVatPaisa(Math.round(Number(price)*100),exempt?null:{rate:vatRate(rate),mode:mode as Exclude<PackageVatMode,"none">});}catch{/* Invalid form input has no preview. */}
 const busy=fetcher.state!=="idle";
 useEffect(()=>{onBusyChange?.(busy);},[busy,onBusyChange]);
 const pppoeApplicable=!protocol||protocol==="pppoe";
 const [formMode,setFormMode]=useState(item?.client_form_mode??"");
 const visible=(field:NetworkField)=>formMode==="package"||packageFieldVisible(packagePolicy,field);
 useEffect(()=>{
  if(fetcher.state==="idle"&&submitted.current&&fetcher.data){
   submitted.current=false;
   if(fetcher.data.ok)onSaved(fetcher.data.message??"Package saved successfully.",fetcher.data.packageId);
  }
 },[fetcher.state,fetcher.data,onSaved]);
 const linked=new Set((item?.vas_services||[]).map((x:any)=>Number(x.vas_service_id)));
 const currentModes=(item?.vas_services||[]).map((x:any)=>x.assignment_mode);
 const defaultMode=item?.vas_mode??(currentModes.length&&currentModes.every((x:string)=>x==="automatic")?"automatic":"manual");
 return <fetcher.Form method="post" action={action} onSubmit={event=>{if(stopSubmitPropagation)event.stopPropagation();if(submitted.current||busy){event.preventDefault();return;}submitted.current=true;onBusyChange?.(true);setClientError(null);}} onInvalid={event=>setClientError((event.target as HTMLInputElement).validationMessage||"Check the highlighted package field.")} onChange={()=>setClientError(null)} aria-busy={busy} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:8,alignItems:"end"}}>
  <label style={compactLabel}>Client network mode<select name="client_form_mode" value={formMode} onChange={e=>setFormMode(e.target.value)} style={input}>
   <option value="">Use global policy</option><option value="selectable">Option 1 · Form Selectable</option><option value="package">Option 2 · Package Auto-Bind</option>
  </select></label>
  <input type="hidden" name="intent" value={item?"update":"create"}/>{item&&<input type="hidden" name="id" value={item.operational_id}/>}
  <label style={compactLabel}>{t("Client Type")}<select name="client_type_id" defaultValue={item?.client_type_id?String(item.client_type_id):""} style={input}><option value="">{t("All client types")}</option>{item?.client_type_id&&!clientTypes.some(x=>x.id===item.client_type_id)&&<option value={item.client_type_id}>{item.client_type_name||t("Saved client type")} ({t("inactive")})</option>}{clientTypes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
  <label style={compactLabel}>{t("Package Name")} *<input name="name" required maxLength={120} defaultValue={item?.name||""} placeholder={t("Package name")} style={input}/></label>
  <label style={compactLabel}>{t("Speed (Mbps)")} *<input name="speed_mbps" type="number" min="1" max="100000" required defaultValue={item?.speed_mbps||""} placeholder={t("Speed")} style={input}/></label>
  <label style={compactLabel}>{t("Bandwidth Allocation (MB)")}<input name="bandwidth_allocation_mb" type="number" min="0" max="1000000000" defaultValue={item?.bandwidth_allocation_mb??""} placeholder={t("For BTRC reports")} style={input}/></label>
  <label style={compactLabel}>{t("Monthly price (BDT)")} *<input name="price" type="number" min="0" max="100000000" step="0.01" required value={price} onChange={e=>setPrice(e.target.value)} placeholder={t("Price")} style={input}/></label>
  {canManageVat&&<label style={compactLabel}>{t("VAT (%)")}<input type="number" min="0" max="100" step="0.01" name="vat_percent" required readOnly={exempt} value={exempt?"0":rate} onChange={e=>setRate(e.target.value)} style={input}/></label>}
  {canManageVat&&vatPolicy&&<><label style={compactLabel}>{t("VAT mode")}<select name="vat_mode" value={mode} onChange={e=>setMode(e.target.value as PackageVatMode)} style={input}><option value="excluded">{t("VAT Excluded")}</option><option value="included">{t("VAT Included")}</option>{vatExempt&&<option value="none">{t("No VAT (exempt)")}</option>}</select></label>{vatPreset&&<button type="button" onClick={()=>{setRate(String(vatPreset.rate));setMode(vatPreset.mode);}}>{t("Use ISP VAT preset")}</button>}{preview&&<output style={{gridColumn:"1/-1"}}>{t("VAT")}: ৳{(preview.vat/100).toFixed(2)} · {t("Total Payable")}: ৳{(preview.total/100).toFixed(2)} ({t("When Apply VAT is enabled")})</output>}</>}
  <label style={compactLabel}>{t("Duration (days)")}<input name="duration_days" type="number" min="1" max="3650" defaultValue={item?.duration_days||30} style={input}/></label>
  <div style={{gridColumn:"1/-1",fontSize:12,fontWeight:600}}>{t("Client form mode")}: {packagePolicy?.mode==="package"?t("Option 2: Package Auto-Bind"):t("Option 1: Form Selectable")}</div>
  {visible("protocol_type")&&<label style={compactLabel}>{t("Network protocol")}<select name="network_protocol" value={protocol} onChange={e=>setProtocol(e.target.value)} style={input}><option value="">{t("Unspecified")}</option>{protocol&&packagePolicy&&!packagePolicy.protocols.some(p=>p===protocol)&&<option value={protocol}>{t("Existing binding (disabled protocol)")}</option>}{Object.entries(protocolNames).filter(([id])=>!packagePolicy||packagePolicy.protocols.some(p=>p===id)).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>}
  {visible("pppoe_server")&&pppoeApplicable&&<label style={compactLabel}>{t("PPPoE server")}<input name="pppoe_server" maxLength={100} defaultValue={item?.pppoe_server??""} style={input}/></label>}
  {visible("ip_pool")&&<label style={compactLabel}>{t("IP pool")}<input name="ip_pool" maxLength={100} defaultValue={item?.ip_pool??""} style={input}/></label>}
  <PackageMikrotikProfileFields routers={routers} profiles={profiles} defaultRouterId={item?.mikrotik_router_id||""} defaultProfileName={item?.mikrotik_profile_name||""} showRouter={visible("mikrotik_router_id")} showProfile={visible("mikrotik_profile")&&pppoeApplicable}/>
  <label style={{...compactLabel,gridColumn:"1/-1"}}>{t("Description")}<textarea name="description" maxLength={500} defaultValue={item?.description||""} rows={2} placeholder={t("Optional package details")} style={{...input,resize:"vertical"}}/></label>
  {vasServices&&<section style={{gridColumn:"1/-1",border:"1px solid #e2e8f0",borderRadius:8,padding:10,background:"#f8fafc"}}>
   <strong style={{display:"block",fontSize:12,marginBottom:7}}>{t("Add VAS (Value Added Service)")}</strong>
   {vasServices.length?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:6}}>{vasServices.map(service=><label key={service.id} style={{display:"flex",alignItems:"flex-start",gap:7,padding:8,border:"1px solid #e2e8f0",borderRadius:7,background:"#fff",fontSize:12,opacity:service.is_active?1:.7}}><input type="checkbox" name="vas_service_ids" value={service.id} defaultChecked={linked.has(service.id)} disabled={!service.is_active&&!linked.has(service.id)}/><span><b>{service.name}{!service.is_active&&" (Inactive; linked)"}</b><small style={{display:"block",color:"#64748b"}}>৳{Number(service.price).toFixed(2)} · {service.billing_cycle==="one_time"?"One time":"Monthly"}</small></span></label>)}</div>:<p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Add active services under Settings → VAS to include them in packages.")}</p>}
   <div style={{display:"flex",gap:14,flexWrap:"wrap",marginTop:9,fontSize:12}}><span style={{fontWeight:700}}>{t("VAS User Assignment")}</span><label><input type="radio" name="assignment_mode" value="automatic" defaultChecked={defaultMode==="automatic"}/> {t("Add Automatically")}</label><label><input type="radio" name="assignment_mode" value="manual" defaultChecked={defaultMode!=="automatic"}/> {t("Add Manually")}</label></div>
  </section>}
  <label style={{display:"flex",alignItems:"center",gap:7,fontSize:12}}><input type="checkbox" name="display_on_profile" value="1" defaultChecked={item?item.display_on_profile!==0:true}/>{t("Show on client profile")}</label>
  <label style={compactLabel}>{t("Status")}<select name="status" defaultValue={item?.status||"active"} style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select></label>
  <PublishedFields sections={extensionSections} values={item?extensionValues[item.operational_id]:{}}/>
  {(clientError||(!busy&&fetcher.data?.error))&&<div role="alert" style={{gridColumn:"1/-1",padding:10,borderRadius:8,background:"#fff1f0",color:"#a33b35"}}>{clientError||fetcher.data?.error}</div>}
  <button type="submit" disabled={busy} style={{...button,opacity:busy?0.65:1}}>{busy?t("Saving…"):item?t("Update"):t("Save package")}</button>
 </fetcher.Form>;
}
