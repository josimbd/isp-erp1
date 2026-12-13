import { StudioTable } from "../components/StudioTable";
import {cidrRange} from "../lib/ipam-prefix";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import IpamLiveMap from "../components/IpamLiveMap";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
type Network={id:number;name:string;network_cidr:string;network_type:string;gateway_ip:string|null;dns_servers:string|null;vlan_id:number|null;pool_start:string|null;pool_end:string|null;zone_name:string|null;sub_zone_name:string|null;box_name:string|null;description:string|null;status:string;source:string;allocated_count:number};
const blank={router_id:"",name:"",network_cidr:"",network_type:"private",gateway_ip:"",dns_servers:"",vlan_id:"",pool_start:"",pool_end:"",zone_name:"",sub_zone_name:"",box_name:"",description:"",status:"planned"};
const types=["private","public","pppoe","static","dhcp","management","transit"];
export default function IpManagementPage(){
  const { t } = useUiLanguage();
const [visualPools,setVisualPools]=useState(false);
const [view,setView]=useState<"monitor"|"registry">("monitor");
const [rows,setRows]=useState<Network[]>([]),[form,setForm]=useState(blank),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(""),[query,setQuery]=useState("");
const [inventory,setInventory]=useState<{id:number;name:string}[]>([]),[allowUnassigned,setAllowUnassigned]=useState(false),[canManage,setCanManage]=useState(false);
const [selectedNetwork,setSelectedNetwork]=useState(""),[allocations,setAllocations]=useState<any[]>([]),[allocIp,setAllocIp]=useState(""),[allocCustomer,setAllocCustomer]=useState(""),[allocType,setAllocType]=useState("reserved"),[allocLabel,setAllocLabel]=useState(""),[allocBusy,setAllocBusy]=useState(false);
async function load(){setLoading(true);try{const r=await fetch("/api/ip-management",{cache:"no-store"});const j=await r.json() as {success:boolean;error?:string;data:Network[];inventory:{id:number;name:string}[];allowUnassigned:boolean;canManage:boolean;visualPools:boolean};if(!r.ok||!j.success)throw new Error(j.error||"Load failed");setRows(j.data||[]);setVisualPools(j.visualPools===true);setInventory(j.inventory);setAllowUnassigned(j.allowUnassigned);setCanManage(j.canManage);setError("");}catch(e){setRows([]);setInventory([]);setCanManage(false);setSelectedNetwork("");setError(e instanceof Error?e.message:"Load failed");}finally{setLoading(false);}}
useEffect(()=>{void load();},[]);
useEffect(()=>{
  setAllocations([]);
  if(!selectedNetwork)return;
  const controller=new AbortController();
  fetch("/api/ip-management/allocations?network_id="+selectedNetwork,{cache:"no-store",signal:controller.signal})
    .then(async r=>{const j=await r.json() as {success?:boolean;error?:string;data:unknown[]};if(!r.ok||!j.success)throw new Error(j.error||"Allocation load failed");if(!controller.signal.aborted)setAllocations(j.data||[]);})
    .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:"Allocation load failed");});
  return ()=>controller.abort();
},[selectedNetwork]);
async function addAllocation(e:React.FormEvent){e.preventDefault();if(!selectedNetwork)return;setAllocBusy(true);setError("");try{const r=await fetch("/api/ip-management/allocations",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({network_id:Number(selectedNetwork),ip_address:allocIp,customer_id:allocCustomer||null,allocation_type:allocType,label:allocLabel})});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Allocation failed");setAllocIp("");setAllocCustomer("");setAllocLabel("");const refresh=await fetch("/api/ip-management/allocations?network_id="+selectedNetwork,{cache:"no-store"});const data=await refresh.json() as any;if(data.success)setAllocations(data.data||[]);}catch(e){setError(e instanceof Error?e.message:"Allocation failed");}finally{setAllocBusy(false);}}
async function releaseAllocation(id:number){if(!confirm("এই IP allocation release করবেন?"))return;try{const r=await fetch("/api/ip-management/allocations?id="+id,{method:"DELETE"});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Release failed");setAllocations(old=>old.map(a=>a.id===id?{...a,status:"released"}:a));}catch(e){setError(e instanceof Error?e.message:"Release failed");}}
const filtered=useMemo(()=>rows.filter(x=>(x.name+" "+x.network_cidr+" "+x.network_type).toLowerCase().includes(query.toLowerCase())),[rows,query]);
async function save(e:React.FormEvent){e.preventDefault();setError("");if(!cidrRange(form.network_cidr)||(!visualPools&&form.network_cidr.includes(":"))){setError("সঠিক IPv4 CIDR দিন, যেমন 10.10.0.0/24");return;}setSaving(true);try{const r=await fetch("/api/ip-management",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Save failed");setForm(blank);await load();}catch(e){setError(e instanceof Error?e.message:"Save failed");}finally{setSaving(false);}}
async function remove(id:number){if(!confirm("এই IP network এবং allocation record মুছে ফেলবেন?"))return;try{const r=await fetch("/api/ip-management?id="+id,{method:"DELETE"});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Delete failed");await load();}catch(e){setError(e instanceof Error?e.message:"Delete failed");}}
function textField(key:keyof typeof blank,label:string,options:React.InputHTMLAttributes<HTMLInputElement>={}){
  return <label htmlFor={"ip-network-"+key}>{t(label)}<input {...options} name={key} id={"ip-network-"+key} value={form[key]} onChange={e=>setForm(s=>({...s,[key]:e.target.value}))}/></label>;
}
return <main className="ipam-page">
  <div className="ipam-page-head">
    <div><Link className="ipam-back" to="/network">‹ {t("Network")}</Link><h1>{t("IP Management")}</h1></div>
    <div className="ipam-page-nav" role="group" aria-label={t("IP Management")}>
      <button type="button" name="ipam-monitor-tab" aria-pressed={view==="monitor"} aria-controls="ipam-monitor" onClick={()=>setView("monitor")}>{t("Address monitoring")}</button>
      <button type="button" name="ipam-registry-tab" aria-pressed={view==="registry"} aria-controls="ipam-registry" onClick={()=>setView("registry")}>{t("Subnet registry")}</button>
    </div>
  </div>
  <div id="ipam-monitor" hidden={view!=="monitor"}><IpamLiveMap active={view==="monitor"}/></div>
  <div id="ipam-registry" className="ipam-registry" hidden={view!=="registry"}>
    {error&&<p role="alert" className="ipam-alert">{error}</p>}
    <section className="ipam-panel" data-menu-key="ipam-networks">
      <div className="ipam-panel-head"><h2>{t("Saved Networks")}</h2>
        <UnifiedSearchBar name="ipam-network-search" aria-label={t("Search network / CIDR")} placeholder={t("Search network / CIDR")} value={query} onQuery={value => setQuery(value)} /></div>
      {loading?<p className="ipam-empty-compact">{t("Loading...")}</p>:!filtered.length?<p className="ipam-empty-compact">{t(query?"No matching networks":"No saved networks yet.")}</p>:
        <div className="ipam-table-wrap" role="region" tabIndex={0} aria-label={t("Saved Networks")}><StudioTable tableId="t1" className="ipam-table"><thead><tr>
        {["Name / CIDR","Type","Gateway / Pool","Location","Status","Allocation","Action"].map(key=><th scope="col" key={key}>{t(key)}</th>)}</tr></thead>
        <tbody>{filtered.map(n=><tr key={n.id}><td><strong>{n.name}</strong><small className="ipam-mono">{n.network_cidr}</small>{n.vlan_id&&<small>VLAN {n.vlan_id}</small>}</td>
          <td>{n.network_type.toUpperCase()}</td><td>{n.gateway_ip||"—"}<small>{n.pool_start||"—"} – {n.pool_end||"—"}</small></td>
          <td>{[n.zone_name,n.sub_zone_name,n.box_name].filter(Boolean).join(" / ")||"—"}</td><td>{t(n.status)}<small>{t("Manual record")}</small></td><td>{n.allocated_count}{visualPools&&<small>{n.network_cidr.includes(":")?"IPv6":"IPv4"} · {String((cidrRange(n.network_cidr)?.end??0n)-(cidrRange(n.network_cidr)?.start??0n)+1n)} addresses</small>}</td>
          <td>{canManage&&<button className="ipam-danger" type="button" onClick={()=>remove(n.id)}>{t("Delete")}</button>}</td></tr>)}</tbody></StudioTable></div>}
    </section>
    {canManage&&<details className="ipam-panel ipam-create" data-menu-key="ipam-add-network"><summary>{t("Add IP Network / Subnet")}</summary>
      <form className="ipam-form" onSubmit={save}>
        <fieldset><legend>{t("Network details")}</legend><div className="ipam-fields">
          <label htmlFor="ip-network-router">{t("Inventory router")}<select id="ip-network-router" name="router_id" value={form.router_id} required={!allowUnassigned} onChange={e=>setForm(s=>({...s,router_id:e.target.value}))}>
            <option value="">{t(allowUnassigned?"Main / Unassigned":"Select router")}</option>{inventory.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          {textField("name","Network Name",{required:true,placeholder:"PPPoE Pool / Office LAN"})}
          {textField("network_cidr","Network CIDR",{required:true,placeholder:"10.10.0.0/24"})}
          <label>{t("Network Type")}<select name="network_type" value={form.network_type} onChange={e=>setForm(s=>({...s,network_type:e.target.value}))}>{types.map(type=><option key={type} value={type}>{t(type)}</option>)}</select></label>
          <label>{t("Status")}<select name="status" value={form.status} onChange={e=>setForm(s=>({...s,status:e.target.value}))}><option value="planned">{t("Planned")}</option><option value="active">{t("Active (manual)")}</option><option value="inactive">{t("Inactive")}</option></select></label>
        </div></fieldset>
        <fieldset><legend>{t("Address range and VLAN")}</legend><div className="ipam-fields">
          {textField("gateway_ip","Gateway IP")}{textField("dns_servers","DNS Servers",{placeholder:"1.1.1.1, 8.8.8.8"})}{textField("vlan_id","VLAN ID",{type:"number",min:1,max:4094})}
          {textField("pool_start","Pool Start IP")}{textField("pool_end","Pool End IP")}
        </div></fieldset>
        <fieldset><legend>{t("Location")}</legend><div className="ipam-fields">
          {textField("zone_name","Zone")}{textField("sub_zone_name","Sub Zone")}{textField("box_name","Box")}
          <label className="ipam-wide">{t("Description")}<textarea name="description" rows={2} value={form.description} onChange={e=>setForm(s=>({...s,description:e.target.value}))}/></label>
        </div></fieldset>
        <button name="ipam-save-network" className="ipam-primary" disabled={saving}>{t(saving?"Saving...":"Save IP Network")}</button>
      </form></details>}
    <section className="ipam-panel" data-menu-key="ipam-allocations"><div className="ipam-panel-head"><h2>{t("IP Allocation / Customer Mapping")}</h2></div>
      <div className="ipam-form"><label>{t("Active Network")}<select name="ipam-active-network" value={selectedNetwork} onChange={e=>setSelectedNetwork(e.target.value)}>
        <option value="">{t("Select subnet")}</option>{rows.filter(n=>n.status==="active").map(n=><option key={n.id} value={n.id}>{n.name} · {n.network_cidr}</option>)}</select></label>
        {selectedNetwork&&canManage&&<form className="ipam-fields" onSubmit={addAllocation}>
          <label>{t("IP Address")}<input name="ip_address" required value={allocIp} onChange={e=>setAllocIp(e.target.value)} placeholder="10.10.0.25"/></label>
          <label>{t("Customer ID (optional)")}<input name="customer_id" type="number" min="1" value={allocCustomer} onChange={e=>setAllocCustomer(e.target.value)}/></label>
          <label>{t("Allocation Type")}<select name="allocation_type" value={allocType} onChange={e=>setAllocType(e.target.value)}>{["reserved","static","dhcp_lease","pppoe","management","gateway"].map(type=><option key={type} value={type}>{t(type)}</option>)}</select></label>
          <label>{t("Label / Note")}<input name="label" value={allocLabel} onChange={e=>setAllocLabel(e.target.value)}/></label>
          <div className="ipam-form-actions"><button name="ipam-allocate" className="ipam-primary" disabled={allocBusy}>{t(allocBusy?"Saving...":"Allocate IP")}</button></div>
        </form>}
      </div>
      {selectedNetwork?<div className="ipam-table-wrap" role="region" tabIndex={0} aria-label={t("IP Allocation / Customer Mapping")}><StudioTable tableId="t2" className="ipam-table"><thead><tr>{["IP Address","Customer","Type","Status","Action"].map(k=><th scope="col" key={k}>{t(k)}</th>)}</tr></thead>
        <tbody>{allocations.map(a=><tr key={a.id}><td className="ipam-address">{a.ip_address}</td><td>{a.customer_name||a.customer_id||a.label||"—"}</td><td>{t(a.allocation_type)}</td><td>{t(a.status)}</td>
          <td>{canManage&&a.status!=="released"?<button className="ipam-danger" onClick={()=>releaseAllocation(a.id)}>{t("Release")}</button>:"—"}</td></tr>)}{!allocations.length&&<tr><td colSpan={5}>{t("No allocation records yet.")}</td></tr>}</tbody></StudioTable></div>:
      <p className="ipam-registry-note">{t("Select an active subnet to view its allocations.")}</p>}
    </section>
  </div>
</main>;
}
