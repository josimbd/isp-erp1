import {useUiLanguage} from "../lib/use-ui-language";
import {useState} from "react";
import {deviceModes,type Vendor} from "../lib/device-workspace";
import {routerJson} from "./MikrotikRouterForm";
export function AddVendorProfile({vendors,close,saved}:{vendors:Vendor[];close:()=>void;saved:(name:string)=>void}){
  const {t}=useUiLanguage();
  const families=(["switch","olt"] as const).filter(f=>vendors.some(v=>v.family===f));
  const [family,choose]=useState(families[0]),[name,setName]=useState(""),[modes,setModes]=useState<string[]>([]),[error,fail]=useState(""),[busy,pending]=useState(false);
  const available=[...new Set(vendors.filter(v=>v.family===family).flatMap(v=>v.modes))];
  return <form onSubmit={async e=>{e.preventDefault();if(busy)return;pending(true);fail("");
    try{await routerJson("/api/network/devices",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"add_vendor",family,name,modes})});saved(name.trim())}
    catch(err){fail(err instanceof Error?err.message:"Could not save profile.")}finally{pending(false)}
  }}><fieldset disabled={busy}><legend>{t("Vendor profile")}</legend>
    <label>{t("Vendor name")}<input name="vendor_name" autoFocus required maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
    <label>{t("Device family")}<select value={family} onChange={e=>{choose(e.target.value as typeof family);setModes([])}}>{families.map(f=><option value={f} key={f}>{f==="switch"?t("Switch / Router"):t("GPON / EPON OLT")}</option>)}</select></label>
    </fieldset><fieldset disabled={busy}><legend>{t("Supported connection modes")}</legend>{available.map(k=><label key={k}><input type="checkbox" checked={modes.includes(k)} onChange={e=>setModes(e.target.checked?[...modes,k]:modes.filter(v=>v!==k))}/>{t(deviceModes[k])}</label>)}</fieldset>
    {error&&<p role="alert">{error}</p>}<footer><button type="button" onClick={close} disabled={busy}>{t("Cancel")}</button><button className="mk-w-primary" disabled={busy||!name.trim()||!modes.length}>{t("Save vendor profile")}</button></footer></form>;
}
