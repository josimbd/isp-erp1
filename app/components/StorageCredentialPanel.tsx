import {useState,useEffect} from "react";
import {useFetcher} from "react-router";
import {providerCredentialFields} from "../lib/storage-provider-credential-fields";
import type {StorageRoutingDraft} from "../lib/storage-routing-draft.server";
import {useUiLanguage} from "../lib/use-ui-language";
export default function StorageCredentialPanel({saved}:{saved:StorageRoutingDraft}){
 const {t}=useUiLanguage();
 const [selected,setSelected]=useState("");
 const [values,setValues]=useState<Record<string,string>>({});
 const [password,setPassword]=useState("");
 const f=useFetcher<{success:boolean;error?:string;profileId?:string;revision?:string;state?:string}>();
 useEffect(()=>{setValues({});setPassword("");setSelected("")},[saved.revision]);
 const p=saved.profiles.find(x=>x.id===selected);
 const fields=p?providerCredentialFields(p.kind):[];
 const busy=f.state!=="idle";
 const submit=()=>{
  if(!p||!saved.revision||!password||!fields.length||fields.some(k=>!values[k]))return;
  f.submit({revision:saved.revision,profileId:p.id,password,credentials:Object.fromEntries(fields.map(k=>[k,values[k]]))},{method:"post",encType:"application/json",action:"?credentialTest=1"});
  setValues({});setPassword("");
 };
 const input={padding:8,border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:8,width:"100%",boxSizing:"border-box" as const};
 return <section data-section-key="storage-provider-credentials" style={{padding:14,border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:12}}>
  <h2>{t("Provider credentials")}</h2>
  <p>{t("Test and save encrypted credentials for a saved profile. Read access only; no live routing or backup is activated. The installation must have an independently provisioned vault key. Private archive endpoints must be independently registered.")}</p>
  <label>{t("Saved provider")}<select style={input} value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setValues({});setPassword("")}}><option value="">{t("Select provider")}</option>{saved.profiles.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
  {p&&fields.length===0&&<p>{t("This provider still requires its existing approved adapter integration.")}</p>}
  {p&&fields.length>0&&<form onSubmit={e=>{e.preventDefault();submit()}}>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",gap:10,marginTop:10}}>
    {fields.map(field=><label key={field}>{t(field)}{field==="privateKey"?<textarea required autoComplete="off" spellCheck={false} rows={3} style={input} value={values[field]||""} onChange={e=>setValues(old=>({...old,[field]:e.target.value}))}/>:<input required autoComplete="off" spellCheck={false} type={["region","branch","clientEmail"].includes(field)?"text":"password"} style={input} value={values[field]||""} onChange={e=>setValues(old=>({...old,[field]:e.target.value}))}/>}</label>)}
    <label>{t("Current administrator password")}<input required type="password" autoComplete="current-password" style={input} value={password} onChange={e=>setPassword(e.target.value)}/></label>
   </div>
   <button disabled={busy} style={{marginTop:12}}>{busy?t("Testing…"):t("Test Connection & Save")}</button>
  </form>}
  {f.data?.profileId===selected&&f.data.revision===saved.revision&&f.data.success?<p role="status">{t("Read verified; encrypted credentials saved. Activation pending.")}</p>:f.data&&!f.data.success?<p role="alert">{f.data.error||t("Provider verification failed")}</p>:null}
 </section>;
}
