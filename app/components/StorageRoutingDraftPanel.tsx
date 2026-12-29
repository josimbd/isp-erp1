import {RestoreSectionDefaults} from "./RestoreSectionDefaults";
import {useEffect,useState,type FormEvent} from "react";
import {Link,useFetcher} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import StorageCredentialPanel from "./StorageCredentialPanel";
import type {StorageRoutingDraft,StorageDestination,StorageRoutingFamily,StorageRule,StorageProviderProfile,StorageProviderKind} from "../lib/storage-routing-draft.server";

const families = [
  ["ping","Ping History"],["graph","Traffic & Bandwidth Graph"],["monitoring","Monitoring Logs"],["btrc","BTRC / IPDR Logs"],["media","NID, Images & Files"],["backup","Automated Backups"],
] as const;
const providerOptions:readonly [StorageProviderKind,string,readonly StorageRoutingFamily[]][]=[
 ["oracle_storage","Ubuntu / Oracle Storage",["ping","graph","monitoring","btrc","media","backup"]],
 ["external_storage","External Log Storage",["monitoring","btrc"]],
 ["prometheus_grafana","Prometheus / Grafana",["ping","graph"]],
 ["firebase_rtdb","Firebase Realtime Database",["ping","graph"]],
 ["upstash_redis","Upstash Redis",["ping","graph"]],
 ["supabase_storage","Supabase Private Storage",["media","backup"]],
 ["backblaze_b2","Backblaze B2",["media","backup"]],
 ["cloudinary","Cloudinary",["media"]],
 ["cloudflare_r2","Cloudflare R2 / Second Account",["media","backup","monitoring","btrc","ping","graph"]],
 ["cloudflare_d1_backup","Cloudflare D1 Backup / Second Account",["backup"]],
 ["github_private_vault","GitHub Private Vault",["backup"]],
 ["telegram_backup","Telegram Encrypted Backup",["backup"]],
];
export default function StorageRoutingDraftPanel({initial,destinations,unavailableCatalog=[]}:{initial:StorageRoutingDraft;destinations:StorageDestination[];unavailableCatalog?:readonly ("collector"|"log")[]}) {
  const {t}=useUiLanguage();
  const [draft,setDraft]=useState(initial);
  const fetcher=useFetcher<{success:boolean;error?:string;applied?:boolean}>();
  useEffect(()=>{setDraft(initial)},[initial.revision]);
  const busy=fetcher.state!=="idle";
  function patch(family:StorageRoutingFamily,change:Partial<StorageRule>) {
    setDraft(old=>({...old,rules:{...old.rules,[family]:{...old.rules[family],...change}}}));
  }
  function addProfile(){
    setDraft(old=>old.profiles.length>=24?old:({...old,profiles:[...old.profiles,{id:crypto.randomUUID(),kind:"cloudflare_r2",label:"",accountRef:"",resourceRef:"",credentialRef:""}]}));
  }
  function editProfile(id:string,change:Partial<StorageProviderProfile>){
    setDraft(old=>({...old,profiles:old.profiles.map(p=>p.id===id?{...p,...change}:p)}));
  }
  function removeProfile(id:string){
    setDraft(old=>({...old,profiles:old.profiles.filter(p=>p.id!==id),rules:Object.fromEntries(Object.entries(old.rules).map(([family,rule])=>{
      const selected=rule.destinations.filter(d=>d!=="external:"+id);
      return [family,{...rule,destinations:selected,enabled:rule.enabled&&selected.length>0}];
    })) as StorageRoutingDraft["rules"]}));
  }
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!busy)fetcher.submit({revision:draft.revision,rules:draft.rules,profiles:draft.profiles},{method:"post",encType:"application/json"});
  }
  const inputStyle={padding:"7px 9px",border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",borderRadius:7,background:"var(--bg-surface,var(--erp-card,#fff))",color:"var(--color-text-main,var(--erp-text,#1e293b))",width:"100%",minWidth:0,boxSizing:"border-box" as const};
  return <section data-section-key="storage-destination-routing" style={{border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",borderRadius:12,padding:16,background:"var(--bg-surface,var(--erp-card,#fff))"}}>
    <h2 style={{fontSize:18,margin:"0 0 8px"}}>{t("Storage & Retention Control")}</h2>
    <p style={{fontSize:13,margin:"0 0 12px"}}>{t("Set up provider profiles now and connect accounts later. Saved configuration does not activate live storage routing.")}</p>
    {unavailableCatalog.length>0&&<p role="status">{t("Some registered destinations are unavailable. Provider profiles can still be saved; unavailable destinations cannot be selected.")}</p>}
    <nav style={{display:"flex",gap:12,flexWrap:"wrap",marginBottom:12}}>
      <Link to="/network/collector/ubuntu">{t("Manage collectors & live collection")}</Link>
      <Link to="/btrc/log-control">{t("Pair log servers & set retention")}</Link>
      <Link to="/btrc/settings">{t("Existing BTRC collection controls")}</Link>
    </nav>
    <form onSubmit={submit}>
      <fieldset disabled={busy} style={{border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",borderRadius:9,padding:12,marginBottom:12,minWidth:0}}>
        <legend>{t("External provider profiles")}</legend>
        <p>{t("Save account and resource identifiers here. Add credentials separately when your account is ready. Live routing remains inactive.")}</p>
        {draft.profiles.length===0&&<p>{t("No provider profiles saved. You can add accounts later.")}</p>}
        {draft.profiles.map(p=><div key={p.id} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,180px),1fr))",gap:8,marginBottom:12}}>
          <label>{t("Provider")}<select style={inputStyle} value={p.kind} onChange={e=>editProfile(p.id,{kind:e.target.value as StorageProviderKind})}>{providerOptions.map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></label>
          <label>{t("Name")}<input required maxLength={80} style={inputStyle} value={p.label} onChange={e=>editProfile(p.id,{label:e.target.value})}/></label>
          <label>{t("Account identifier")}<input maxLength={128} style={inputStyle} value={p.accountRef} onChange={e=>editProfile(p.id,{accountRef:e.target.value})}/></label>
          <label>{t("Resource identifier")}<input required maxLength={256} style={inputStyle} value={p.resourceRef} onChange={e=>editProfile(p.id,{resourceRef:e.target.value})}/></label>
          <button type="button" onClick={()=>removeProfile(p.id)}>{t("Remove draft profile")}</button>
        </div>)}
        <button type="button" disabled={draft.profiles.length>=24} onClick={addProfile}>{t("Add provider profile")}</button>
      </fieldset>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,280px),1fr))",gap:12}}>
        {families.map(([family,label])=>{
          const rule=draft.rules[family];
          const options:StorageDestination[]=[...destinations.filter(d=>d.kind!=="external"&&
            (d.kind!=="log"||family==="monitoring"||family==="btrc")&&
            (d.id!=="cf:d1"||family!=="media")&&(d.kind!=="collector"||family!=="media"&&family!=="backup")),
            ...draft.profiles.filter(p=>providerOptions.find(x=>x[0]===p.kind)?.[2].includes(family))
              .map(p=>({id:"external:"+p.id,label:(p.label||t("Unnamed provider"))+" · "+t("Unverified"),kind:"external" as const,provider:p.kind,online:null}))];
          const orphan=rule.destinations.filter(id=>!options.some(d=>d.id===id));
          return <fieldset key={family} disabled={busy} style={{border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",borderRadius:9,padding:12,minWidth:0}}>
            <legend style={{fontWeight:700}}>{t(label)}</legend>
            <label style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}><input type="checkbox" role="switch" checked={rule.enabled} onChange={e=>patch(family,{enabled:e.target.checked})}/>{t("Planned routing (inactive)")}: {rule.enabled?"ON":"OFF"}</label>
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
      <button type="submit" disabled={busy} style={{marginTop:12,padding:"9px 14px",border:0,borderRadius:8,background:"var(--color-primary,var(--erp-primary,#0088CC))",color:"#fff",fontWeight:700}}>{busy?t("Saving…"):t("Save storage configuration")}</button>
      <RestoreSectionDefaults busy={busy} description={["Turn off draft routes and clear their destinations. Keep saved accounts and live routes.","খসড়া রুট বন্ধ করে গন্তব্য নির্বাচন সরানো হবে। সংরক্ষিত অ্যাকাউন্ট ও চালু রুট অপরিবর্তিত থাকবে।"]}
       restore={()=>{
        const rules=Object.fromEntries(Object.keys(initial.rules).map(key=>[key,{enabled:false,mode:"failover",destinations:[]}]));
        fetcher.submit({revision:initial.revision,rules,profiles:initial.profiles},{method:"post",encType:"application/json"});
       }}/>
      <p role="status" style={{fontSize:13}}>{fetcher.data?(fetcher.data.success?t("Storage configuration saved. Live routing is inactive."):t(fetcher.data.error||"Unable to save configuration")):t("Provider connections are optional. No live routing is activated by this page.")}</p>
    </form>
    <StorageCredentialPanel saved={initial}/>
  </section>;
}
