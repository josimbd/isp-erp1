import {useEffect,useState,type FormEvent} from "react";
import {Link,useFetcher} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import type {StorageRoutingDraft,StorageDestination,StorageRoutingFamily,StorageRule} from "../lib/storage-routing-draft.server";

const families = [
  ["ping","Ping History"],["graph","Traffic & Bandwidth Graph"],["monitoring","Monitoring Logs"],["btrc","BTRC / IPDR Logs"],
] as const;
export default function StorageRoutingDraftPanel({initial,destinations}:{initial:StorageRoutingDraft;destinations:StorageDestination[]}) {
  const {t}=useUiLanguage();
  const [draft,setDraft]=useState(initial);
  const fetcher=useFetcher<{success:boolean;error?:string;applied?:boolean}>();
  useEffect(()=>{setDraft(initial)},[initial.revision]);
  const busy=fetcher.state!=="idle";
  function patch(family:StorageRoutingFamily,change:Partial<StorageRule>) {
    setDraft(old=>({...old,rules:{...old.rules,[family]:{...old.rules[family],...change}}}));
  }
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!busy)fetcher.submit({revision:draft.revision,rules:draft.rules},{method:"post",encType:"application/json"});
  }
  const inputStyle={padding:"7px 9px",border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:7,background:"var(--erp-surface,#fff)",color:"var(--erp-text,#1e293b)"};
  return <section data-section-key="storage-destination-routing" style={{border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:12,padding:16,background:"var(--erp-surface,#fff)"}}>
    <h2 style={{fontSize:18,margin:"0 0 8px"}}>{t("Storage & Retention Control")}</h2>
    <p style={{fontSize:13,margin:"0 0 12px"}}>{t("Choose desired destinations for each history family. Changes are saved as a draft; live collection and existing storage stay unchanged until verified activation.")}</p>
    <nav style={{display:"flex",gap:12,flexWrap:"wrap",marginBottom:12}}>
      <Link to="/network/collector/ubuntu">{t("Manage collectors & live collection")}</Link>
      <Link to="/btrc/log-control">{t("Pair log servers & set retention")}</Link>
      <Link to="/btrc/settings">{t("Existing BTRC collection controls")}</Link>
    </nav>
    <form onSubmit={submit}>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,280px),1fr))",gap:12}}>
        {families.map(([family,label])=>{
          const rule=draft.rules[family];
          const options=destinations.filter(d=>d.kind!=="log"||family==="monitoring"||family==="btrc");
          const orphan=rule.destinations.filter(id=>!options.some(d=>d.id===id));
          return <fieldset key={family} disabled={busy} style={{border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:9,padding:12,minWidth:0}}>
            <legend style={{fontWeight:700}}>{t(label)}</legend>
            <label style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}><input type="checkbox" role="switch" checked={rule.enabled} onChange={e=>patch(family,{enabled:e.target.checked})}/>{t("Desired collection")}: {rule.enabled?"ON":"OFF"}</label>
            <label style={{display:"grid",gap:5,fontSize:13}}>{t("Delivery mode")}<select style={inputStyle} value={rule.mode} onChange={e=>patch(family,{mode:e.target.value==="mirror"?"mirror":"failover"})}><option value="failover">{t("Primary → backup")}</option><option value="mirror">{t("Replicate to selected destinations")}</option></select></label>
            <p style={{fontSize:12,margin:"12px 0 6px"}}>{t("Select up to eight destinations. Selection order sets failover priority.")}</p>
            <div style={{maxHeight:220,overflowY:"auto",display:"grid",gap:7}}>
            {options.map(d=>{const index=rule.destinations.indexOf(d.id);return <label key={d.id} style={{display:"flex",alignItems:"start",gap:8,fontSize:13}}><input type="checkbox" checked={index>=0} disabled={index<0&&rule.destinations.length>=8} onChange={e=>patch(family,{destinations:e.target.checked?[...rule.destinations,d.id]:rule.destinations.filter(id=>id!==d.id)})}/><span>{index>=0?"#"+(index+1)+" · ":""}{d.label}{d.online===null?"":d.online?" · "+t("Heartbeat online"):" · "+t("Offline")}</span></label>})}
            </div>
            {orphan.map(id=><button key={id} type="button" style={{...inputStyle,marginTop:6}} onClick={()=>patch(family,{destinations:rule.destinations.filter(v=>v!==id)})}>{t("Remove unavailable destination")}</button>)}
            {family==="btrc"&&<p style={{fontSize:12}}>{t("OFF is a desired optional routing setting only. Required regulatory collection and retention must remain compliant.")}</p>}
          </fieldset>
        })}
      </div>
      <button type="submit" disabled={busy} style={{marginTop:12,padding:"9px 14px",border:0,borderRadius:8,background:"#0088CC",color:"#fff",fontWeight:700}}>{busy?t("Saving…"):t("Save routing draft")}</button>
      <p role="status" style={{fontSize:13}}>{fetcher.data?(fetcher.data.success?t("Draft saved. Activation pending."):fetcher.data.error||t("Unable to save draft")):t("No live routing changes are applied by this menu yet.")}</p>
    </form>
  </section>;
}
