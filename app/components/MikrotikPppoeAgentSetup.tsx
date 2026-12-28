import {collectionFromForm} from "../lib/mikrotik-collection";
import {CollectionPresetField,RouterCollectionSettings} from "./RouterCollectionSettings";
import {useUiLanguage} from "../lib/use-ui-language";
import {NetworkLocationFields,type NetworkLocationOptions} from "./NetworkLocationFields";
import {useCallback,useEffect,useRef,useState} from "react";
import {PPPOE_AGENT_SCHEDULER_HOOK} from "../lib/mikrotik-pppoe-agent-template";
import MikrotikOneLineInstaller from "./MikrotikOneLineInstaller";

type Router={id:number;name:string;is_active:number};
type Agent={router_id:number;router_name:string;is_active:number;webhook_name:string|null;rotated_at:string|null;last_seen_at:string|null;agent_online:number;configured:number;telemetry_router_id:number;linked_inventory_router_id:number|null};
type SetupResult={success?:boolean;agents?:Agent[];telemetry_routers?:{id:number;name:string;is_active:number;mikrotik_router_id:number|null;last_seen_at:string|null;telemetry_online:number}[];unlinked_telemetry?:{id:number;name:string}[];can_link?:boolean;error?:string};
const shell:React.CSSProperties={padding:18,border:"1px solid var(--erp-border,#dbe5ef)",borderRadius:12,background:"var(--erp-card,#fff)",color:"var(--erp-text,#203348)"};
const input:React.CSSProperties={width:"100%",padding:"10px 12px",border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:8,background:"var(--erp-card,#fff)",color:"inherit",minWidth:0};
const action:React.CSSProperties={padding:"10px 13px",borderRadius:8,border:"1px solid var(--erp-border,#b6c7d8)",fontWeight:700,background:"var(--erp-surface-alt,#f6fafc)",color:"inherit",cursor:"pointer"};
const read=async(r:Response)=>{const j=await r.json().catch(()=>({})) as Record<string,any>;if(!r.ok||!j.success)throw new Error(String(j.error||"Request failed (HTTP "+r.status+")"));return j;};

export default function MikrotikPppoeAgentSetup({routers,canManage,branches,pops,onRegistrationChanged}:NetworkLocationOptions & {routers:Router[];canManage:boolean;onRegistrationChanged:()=>Promise<void>}){
 const {t}=useUiLanguage();
 const [payload,setPayload]=useState<SetupResult|null>(null);
 const [selected,setSelected]=useState("");
 const [webhookName,setWebhookName]=useState("JOS-ERP");
 const [inventoryId,setInventoryId]=useState("");
 const [addRouterName,setAddRouterName]=useState("");
 const [addInventoryRouterId,setAddInventoryRouterId]=useState("");
 const [httpsTab,setHttpsTab]=useState<"active"|"archived">("active");
 const [httpsEditId,setHttpsEditId]=useState<number|null>(null);
 const [httpsEditName,setHttpsEditName]=useState("");
 const formatBdTime=(value:string|null)=>{
  if(!value)return "—";
  const str=String(value).trim();
  const normalized=/Z$|[+-]\d{2}:\d{2}$/.test(str)?str:str.replace(" ","T")+"Z";
  const date=new Date(normalized);
  if(Number.isNaN(date.getTime()))return str;
  return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(date);
 };
 const [newKey,setNewKey]=useState("");
 const [keyRouter,setKeyRouter]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const editorRef=useRef<HTMLElement>(null);
 const editing=canManage&&payload?.can_link?payload.telemetry_routers?.find(row=>row.id===httpsEditId):undefined;
 const openEditor=useCallback((id:number,name:string)=>{
  setSelected(String(id));setHttpsEditId(id);setHttpsEditName(name);
  setError("");setNotice("");
  editorRef.current?.focus();
 },[]);
 useEffect(()=>{if(editing)editorRef.current?.focus();},[editing?.id]);
 const refresh=useCallback(async()=>{
  const j=await read(await fetch("/api/mikrotik/pppoe-agents",{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}})) as SetupResult;
  setPayload(j);
  setSelected(prev=>prev||String((j.agents||[]).find(a=>a.is_active)?.router_id||""));
 },[]);
 useEffect(()=>{
  let live=true;
  void refresh().catch(e=>{if(live)setError(e instanceof Error?e.message:"Agent setup unavailable");});
  const timer=window.setInterval(()=>{void refresh().catch(()=>{});},30000);
  return()=>{live=false;window.clearInterval(timer);};
 },[refresh]);
 const agent=(payload?.agents||[]).find(a=>String(a.router_id)===selected);
 const agentTelemetry=(payload?.telemetry_routers||[]).find(r=>r.id===agent?.router_id);
 useEffect(()=>{setWebhookName(agent?.webhook_name||"JOS-ERP");setInventoryId("");setNewKey("");setKeyRouter(0);},[agent?.router_id]);
 const stagedLegacyKey=canManage&&agent?.is_active===1&&agent.router_id===keyRouter&&Number(selected)===keyRouter?newKey:"";
 const perform=async(operation:"create"|"rotate")=>{
  if(!agent||!canManage)return;
  if(operation==="rotate"&&!window.confirm("Rotate the PPPoE Agent key for "+agent.router_name+"? The old agent key stops working immediately. You must install the new one-time agent script on that router. The HTTPS telemetry key, existing telemetry sender and scheduler are unchanged."))return;
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/mikrotik/pppoe-agents",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({router_id:agent.router_id,webhook_name:webhookName.trim(),operation})}));
   setNewKey(String(j.token||""));setKeyRouter(agent.router_id);
   await refresh();
   setNotice(operation==="rotate"?"PPPoE Agent key rotated; its old key no longer works. Use the one-line installer after checking it.":"PPPoE Agent key created. Copy the one-line installer.");
  }catch(e){setError(e instanceof Error?e.message:"Agent action failed");}
  finally{setBusy(false);}
 };
 const refreshRegistrationLists=async()=>{
  const results=await Promise.allSettled([refresh(),onRegistrationChanged()]);
  if(results.some(result=>result.status==="rejected"))setError("Registration saved. Refresh the page to load the latest router lists.");
 };
 const addHttpsRouter=async(form:HTMLFormElement,legacy?:{id:number;name:string})=>{
  const name=legacy?.name??addRouterName.trim();
  const fields=new FormData(form);
  const collection=collectionFromForm(fields);
  const branchId=Number(fields.get("branch_id"))||null;
  const popId=Number(fields.get("pop_id"))||null;
  const existing=legacy?null:addInventoryRouterId;
  if(!canManage||busy||(!name&&!addInventoryRouterId))return;
  if(!existing&&!branchId&&!payload?.can_link){setError("Select your assigned Branch/POP.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/network-ingest/routers",{
    method:"POST",credentials:"same-origin",
    headers:{"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify(!existing&&branchId?{operation:"register_scoped",name,collection,branch_id:branchId,pop_id:popId,registration_id:legacy?.id??null}:{name,collection,mikrotik_router_id:addInventoryRouterId?Number(addInventoryRouterId):null})
   }));
   const id=Number(j.router?.id);
   if(!Number.isSafeInteger(id)||id<=0)throw new Error("Router registration returned no valid ID");
   setSelected(String(id));setAddRouterName("");setAddInventoryRouterId("");
   setNotice(j.already_registered
    ?"This HTTPS router already exists. Selected its saved registration; no credential or scheduler was changed."
    :String(j.router.name||name)+" · HTTPS #"+id+" registered.");
   setHttpsTab("active");
   await refreshRegistrationLists();
  }catch(e){setError(e instanceof Error?e.message:"Could not register HTTPS router");}
  finally{setBusy(false);}
 };
 const renameHttpsRouter=async(event:React.FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  if(!editing||busy)return;
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/network-ingest/routers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({operation:"rename",router_id:editing.id,name:httpsEditName.trim()})}));
   await refreshRegistrationLists();setNotice(String(j.message||"HTTPS Router name saved."));
  }catch(e){setError(e instanceof Error?e.message:"HTTPS router edit failed");}
  finally{setBusy(false);}
 };
 const changeHttpsArchive=async(id:number,op:"archive"|"restore")=>{
  if(!canManage||!payload?.can_link||busy)return;
  if(op==="archive"&&!window.confirm(t("Set this unused HTTPS registration Inactive? Linked and credentialed registrations remain protected; no token, history or scheduler will be deleted.")))return;
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/network-ingest/routers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({operation:op,router_id:id})}));
   if(op==="archive"&&selected===String(id))setSelected("");
   await refreshRegistrationLists();
   setNotice(String(j.message||"Router status updated; no data deleted."));
  }catch(e){setError(e instanceof Error?e.message:"Could not update HTTPS router archive status");}
  finally{setBusy(false);}
 };
 const linkExisting=async()=>{
  if(!agent||!inventoryId||!payload?.can_link)return;
  setBusy(true);setError("");setNotice("");
  try{
   await read(await fetch("/api/network-ingest/routers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({existing_ingest_router_id:agent.router_id,mikrotik_router_id:Number(inventoryId)})}));
   await refreshRegistrationLists();setNotice("Existing telemetry registration linked. The working token and script were not changed.");
  }catch(e){setError(e instanceof Error?e.message:"Could not link existing telemetry router");}
  finally{setBusy(false);}
 };
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);setNotice("Copied. Keep the agent key and script confidential.");}catch{setError("Clipboard permission denied. Select and copy the code manually.");}};
 return <section id="https-router-setup" style={shell}>
   <div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"start",flexWrap:"wrap"}}>
    <div><div style={{fontSize:12,color:"#64748b"}}>MikroTik Server / PPPoE Management</div><h2 style={{fontSize:19,margin:"5px 0"}}>JOS-ERP PPPoE Agent &amp; Webhook</h2><p style={{margin:"5px 0 12px",fontSize:13,color:"#526477",lineHeight:1.5}}>Dedicated outbound HTTPS PPPoE control. Existing MikroTik, telemetry token, 30-second scheduler, billing and customer history remain unchanged.</p></div>
    <button type="button" onClick={()=>void refresh().catch(e=>setError(String(e)))} style={action} disabled={busy}>Refresh Status</button>
   </div>
   {error?<p role="alert" style={{padding:9,background:"#fff1f2",color:"#991b1b",borderRadius:7}}>{error}</p>:null}
   {notice?<p role="status" style={{padding:9,background:"#f1f5f9",color:"#164e63",borderRadius:7}}>{notice}</p>:null}
   {httpsEditId!==null&&canManage&&payload&&!editing&&<p role="status">{t("This registration is unavailable for editing.")}</p>}
   {editing&&<section key={editing.id} ref={editorRef} id="https-registration-editor" aria-labelledby="https-registration-editor-title"
      tabIndex={-1} style={{margin:"14px 0",padding:14,border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:9,background:"var(--erp-card,#fff)",display:"grid",gap:12}}>
     <h3 id="https-registration-editor-title" style={{margin:0}}>{t("Edit")} · {editing.name} · HTTPS #{editing.id}</h3>
     <form onSubmit={renameHttpsRouter} style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}>
       <label style={{display:"grid",gap:5}}>{t("Router Display Name")}<input style={input} name="https_router_name" value={httpsEditName} onChange={e=>setHttpsEditName(e.target.value)} required maxLength={80}/></label>
       <button type="submit" disabled={busy||!httpsEditName.trim()||httpsEditName.trim()===editing.name} style={action}>{t("Save name")}</button>
     </form>
     {editing.is_active===1&&editing.mikrotik_router_id===null&&branches.length>0&&<form onSubmit={event=>{event.preventDefault();void addHttpsRouter(event.currentTarget,editing);}}
        style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(155px,1fr))",gap:10,alignItems:"end"}}>
       <NetworkLocationFields branches={branches} pops={pops}/>
       <button type="submit" disabled={busy||httpsEditName.trim()!==editing.name} style={action}>{t("Assign location to this router")}</button>
       {httpsEditName.trim()!==editing.name&&<small>{t("Save the name before assigning a location.")}</small>}
     </form>}
     <button type="button" disabled={busy} style={{...action,justifySelf:"start"}} onClick={()=>setHttpsEditId(null)}>{t("Close")}</button>
   </section>}
   {canManage?<div style={{margin:"14px 0",padding:13,border:"1px solid #bdd8ef",background:"#f4f9fd",borderRadius:10}}>
     <strong style={{fontSize:14}}>Add HTTPS / CGNAT Telemetry Router</strong>
     <p style={{fontSize:12,color:"#475569",margin:"6px 0 10px"}}>Register a new private-IP MikroTik without public API-SSL. This does not issue or rotate a telemetry token, install a script, or affect saved routers. Check the existing list first to avoid duplicates.</p>
     <form onSubmit={e=>{e.preventDefault();void addHttpsRouter(e.currentTarget);}} style={{display:"grid",gap:10,gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",alignItems:"end"}}>
      <label style={{display:"grid",gap:5,fontSize:13,fontWeight:700}}>New HTTPS Router Name
       <input style={input} value={addRouterName} onChange={e=>setAddRouterName(e.target.value)} placeholder="e.g. New-POP-MikroTik" maxLength={80} required={!addInventoryRouterId} disabled={busy}/>
      </label>
      {!addInventoryRouterId&&<CollectionPresetField/>}
      {!addInventoryRouterId&&<NetworkLocationFields branches={branches} pops={pops} allowUnassigned={Boolean(payload?.can_link)}/>}
      <details onToggle={event=>{if(!event.currentTarget.open)setAddInventoryRouterId("");}}>
        <summary>{t("Use a router already in inventory")}</summary>
        <select name="existing_inventory_router" aria-label="Existing inventory router" style={input} value={addInventoryRouterId} onChange={e=>setAddInventoryRouterId(e.target.value)} disabled={busy}>
          <option value="">{t("Select saved router")}</option>
          {routers.filter(r=>r.is_active).map(r=><option key={r.id} value={r.id}>{r.name} (#{r.id})</option>)}
        </select>
      </details>
      <button type="submit" style={{...action,background:"#1e415c",color:"white"}} disabled={busy||(!addRouterName.trim()&&!addInventoryRouterId)}>{busy?"Working…":"Add HTTPS Router"}</button>
     </form>
    </div>:null}
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:12}}>
    <label style={{display:"grid",gap:5,fontSize:13,fontWeight:700}}>Registered MikroTik
     <select style={input} value={selected} onChange={e=>{setSelected(e.target.value);setHttpsEditId(null);setNewKey("");setKeyRouter(0);setError("");setNotice("");}}>
      <option value="">Select router</option>
      {(payload?.agents||[]).map(r=><option key={r.router_id} value={r.router_id}>{r.router_name}</option>)}
     </select></label>
    <div style={{display:"grid",alignContent:"end",gap:5,fontSize:12,color:"#64748b"}}><span>Installer label: <code>{webhookName||"JOS-ERP"}</code></span><span>Label only appears in the generated script comment; it does not affect the key or connection.</span></div>
   </div>
   {agent&&canManage?<div style={{display:"flex",gap:9,flexWrap:"wrap"}}>
      <button type="button" style={{...action,background:"#1e415c",color:"#fff"}} disabled={busy||Boolean(agent.configured)} onClick={()=>void perform("create")}>Generate Agent Key</button>
      <button type="button" style={{...action,borderColor:"#d97706",color:"#92400e"}} disabled={busy||!agent.configured} onClick={()=>void perform("rotate")}>Rotate Agent Key</button>
   </div>:null}
   {agent&&!canManage?<p style={{fontSize:12,color:"#64748b",margin:"8px 0"}}>Read-only mode. MikroTik management permission is required to issue or rotate an agent key.</p>:null}
   {!payload&&!error?<p style={{fontSize:12,color:"#64748b"}}>Checking saved router and agent settings...</p>:null}
   {payload&&!payload.agents?.length?<p style={{fontSize:13,color:"#9a3412"}}>No active HTTPS/CGNAT router registered. Add a new one using the form above, or check for an existing registration before creating duplicates.</p>:null}
   {payload?.telemetry_routers?.length?<div style={{marginTop:10,padding:11,border:"1px solid #cbd5e1",borderRadius:8,background:"#f8fafc"}}>
     <strong style={{fontSize:13}}>Existing HTTPS / CGNAT Router Registrations</strong>
     <div role="group" aria-label="HTTPS router status" style={{display:"flex",gap:8,margin:"10px 0",flexWrap:"wrap"}}>
      <button type="button" style={{...action,background:httpsTab==="active"?"#1e415c":"#e5e7eb",color:httpsTab==="active"?"#fff":"#334155"}} onClick={()=>setHttpsTab("active")}>Active ({(payload.telemetry_routers||[]).filter(r=>r.is_active===1).length})</button>
      <button type="button" style={{...action,background:httpsTab==="archived"?"#1e415c":"#e5e7eb",color:httpsTab==="archived"?"#fff":"#334155"}} onClick={()=>setHttpsTab("archived")}>{t("Inactive")} ({(payload.telemetry_routers||[]).filter(r=>r.is_active!==1).length})</button>
     </div>
     <p style={{fontSize:12,margin:"5px 0 8px",color:"#475569"}}>These are previously registered telemetry routers. They are not the same as the public API-SSL inventory; no duplicate router is created here.</p>
     <div style={{display:"grid",gap:7}}>{payload.telemetry_routers.filter(t=>httpsTab==="active"?t.is_active===1:t.is_active!==1).map(registration=><div key={registration.id} style={{display:"flex",gap:10,flexWrap:"wrap",fontSize:12,borderTop:"1px solid #e2e8f0",paddingTop:7}}>
       <strong>{registration.name} (#{registration.id})</strong>
       <span style={{color:registration.is_active===1?(registration.telemetry_online?"#087443":"#b42318"):"#64748b",fontWeight:700}}>{registration.is_active!==1?t("Inactive"):registration.last_seen_at?(registration.telemetry_online?"Online":"Offline"):"No heartbeat"}</span>
       <span>Inventory: {registration.mikrotik_router_id?"Linked #"+registration.mikrotik_router_id:"Not linked"}</span>
       <span>Last HTTPS: {formatBdTime(registration.last_seen_at)}</span>
       {canManage&&payload?.can_link?<button type="button" style={{...action,padding:"4px 8px",fontSize:11,color:"#226a97"}} disabled={busy} onClick={()=>openEditor(registration.id,registration.name)}>Edit</button>:null}
       {canManage&&payload?.can_link&&!registration.mikrotik_router_id?<button type="button" title={registration.is_active?"Set unused HTTPS router Inactive. Credentialed and previously active routers remain protected.":"Activate HTTPS router"} disabled={busy} style={{...action,padding:"4px 8px",fontSize:11,color:registration.is_active?"#9f1239":"#15803d"}} onClick={()=>void changeHttpsArchive(registration.id,registration.is_active?"archive":"restore")}>{registration.is_active?"Set Inactive": "Activate"}</button>:registration.mikrotik_router_id?<a href={"/modules/mikrotik?router_id="+registration.mikrotik_router_id}>{t("Router record settings")}</a>:null}
     </div>)}</div>
     {payload.telemetry_routers.filter(t=>httpsTab==="active"?t.is_active===1:t.is_active!==1).length===0?<p style={{fontSize:12,color:"#64748b"}}>No {httpsTab==="archived"?t("Inactive"):t("Active")} HTTPS routers.</p>:null}

   </div>:null}
   {agent&&agent.is_active===1&&canManage&&payload?.can_link&&<details key={agent.router_id}><summary>{t("Collection settings")}</summary>
     <RouterCollectionSettings kind="telemetry" id={agent.router_id} name={agent.router_name} canManage={canManage}/>
   </details>}
   {agent?<div style={{marginTop:14,display:"grid",gap:10}}>
    {canManage&&agent.linked_inventory_router_id&&<a data-menu-key="mikrotik-full-agent-installer" href={"/modules/mikrotik?router_id="+agent.linked_inventory_router_id+"&installer=1"}>Full PPPoE + Monitoring + SNMP one-line setup</a>}
    <div style={{display:"flex",flexWrap:"wrap",gap:12,fontSize:12,color:"#425466"}}>
      <span><b>Agent key:</b> {agent.configured?"Stored as hash; not proof of connection":"Not provisioned"}</span>
      <span><b>HTTPS router:</b> #{agent.telemetry_router_id}</span><span><b>PPPoE inventory mapping:</b> {agent.linked_inventory_router_id?"Linked #"+agent.linked_inventory_router_id:"Not linked"}</span>
      <span><b>Last authenticated agent check-in:</b> {formatBdTime(agent.last_seen_at)}</span>
    </div>
    <div style={{display:"grid",gap:7,padding:12,border:"1px solid #cbd5e1",borderRadius:9,background:"#f8fafc",fontSize:12}}>
      <div style={{display:"flex",gap:14,flexWrap:"wrap",alignItems:"center"}}>
       <strong style={{color:agent.configured?(agent.agent_online===1?"#087443":"#b42318"):"#64748b"}}>
        PPPoE Agent: {!agent.configured?"Not provisioned":agent.agent_online===1?"Authenticated heartbeat online":agent.last_seen_at?"Offline / last check-in stale":"Never checked in"}
       </strong>
       <span><b>HTTPS Telemetry:</b> {agentTelemetry?.telemetry_online===1?"Online (independent)":agentTelemetry?"Offline / stale":"Status unavailable"}</span>
      </div>
      {agent.configured&&agent.agent_online!==1?<p style={{margin:0,color:"#92400e"}}>
       ERP has not received an authenticated PPPoE Agent request. If the agent script was removed or its install failed, use Rotate Agent Key above, then install the generated script on this router. This affects only the PPPoE Agent key; HTTPS telemetry and its existing scheduler are independent.
      </p>:agent.agent_online===1?<p style={{margin:0,color:"#475569"}}>
       The PPPoE Agent checked in recently. This confirms authentication only; individual customer ON/OFF commands still require a successful RouterOS ACK.
      </p>:<p style={{margin:0,color:"#475569"}}>Create an agent key only when preparing a reviewed RouterOS installation. No router script is installed automatically.</p>}
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
       <span><b>Agent endpoint:</b> <code>/api/mikrotik/pppoe-agents/{agent.router_id}/commands</code></span>
      </div>
      <p style={{margin:0,color:"#64748b"}}>Do not add a second scheduler. The generated installer refuses to overwrite an existing agent script.</p>
    </div>
    {agent.configured?<p style={{fontSize:12,color:"#92400e",margin:0}}>Existing key cannot be displayed again. Rotating invalidates the old PPPoE agent key immediately; it does not rotate the telemetry key. Run the new agent only after validating a test PPPoE account.</p>:null}
    {!agent.linked_inventory_router_id?<div style={{border:"1px solid #fcd34d",borderRadius:9,padding:12,background:"#fffdf3"}}>
      <strong style={{fontSize:13}}>PPPoE customer mapping still required for automatic ON/OFF</strong>
      <p style={{fontSize:12,margin:"5px 0 8px"}}>{t("PPPoE commands remain Pending until a customer is mapped to this router.")} {t("Assign this registration to its location once. If the physical router is already saved, select that record below.")}</p>
      {payload?.can_link&&branches.length>0&&<button type="button" disabled={busy} style={action} onClick={()=>openEditor(agent.router_id,agent.router_name)}>{t("Assign location to this router")}</button>}
      {payload?.can_link?<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
       <select aria-label="Existing API-SSL inventory router" style={{...input,maxWidth:320}} value={inventoryId} onChange={e=>setInventoryId(e.target.value)}><option value="">Choose exact existing inventory router</option>{routers.filter(r=>r.is_active).map(r=><option key={r.id} value={r.id}>{r.name} (#{r.id})</option>)}</select>
       <button type="button" style={action} disabled={busy||!inventoryId} onClick={()=>void linkExisting()}>Link Exact Router</button>
      </div>:<p style={{fontSize:12}}>An administrator must link the HTTPS router to the correct existing inventory record.</p>}
    </div>:null}
    {stagedLegacyKey?<div style={{background:"var(--erp-surface-alt,#f6fafc)",border:"1px solid var(--erp-border,#dbe5ef)",padding:13,borderRadius:9,display:"grid",gap:9}}>
      <MikrotikOneLineInstaller routerId={Number(selected)} token={stagedLegacyKey} legacy/>
      <details><summary>Existing sender hook (legacy compatibility)</summary>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}><strong style={{fontSize:12}}>Existing 30s sender hook:</strong><code>{PPPOE_AGENT_SCHEDULER_HOOK}</code><button type="button" style={action} onClick={()=>void copy(PPPOE_AGENT_SCHEDULER_HOOK)}>Copy Hook</button></div>
      <p style={{fontSize:12,color:"#92400e",margin:0}}>Production safety: verify script execution on a test PPPoE account, then add the hook to the existing scheduled sender script. No new Scheduler. Keys and installer disappear from this page after a reload.</p>
      </details>
    </div>:null}
   </div>:null}
 </section>;
}

