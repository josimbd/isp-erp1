import {useUiLanguage} from "../lib/use-ui-language";
import {useEffect,useState} from "react";
import type {CollectorPreset,Driver,PresetRow} from "../lib/collector-profiles";

export function CollectorPresetSelect({driver,apply,accept}:{driver:Driver;apply:(p:CollectorPreset)=>void;accept?:(p:CollectorPreset)=>boolean}) {
  const {t}=useUiLanguage();
  const [rows,setRows]=useState<PresetRow[]>([]);
  const [failed,setFailed]=useState(false);
  const [selected,select]=useState("");
  useEffect(()=>{
    const ctrl=new AbortController();
    setRows([]);setFailed(false);select("");
    void (async()=>{
      try {
        const r=await fetch("/api/collector/profiles?driver="+encodeURIComponent(driver),{credentials:"same-origin",cache:"no-store",signal:ctrl.signal});
        if(r.status===403)return;
        if(!r.ok)throw Error();
        const data=await r.json() as {profiles:PresetRow[]};
        if(!Array.isArray(data.profiles))throw Error("Invalid catalog response.");
        if(!ctrl.signal.aborted)setRows(data.profiles);
      }catch{if(!ctrl.signal.aborted)setFailed(true);}
    })();
    return ()=>ctrl.abort();
  },[driver]);
  const options=rows.filter(r=>!accept || accept(r.preset));
  if(failed)return <small role="status">{t("Published device profiles are temporarily unavailable.")}</small>;
  if(!options.length)return null;
  return <label>{t("Device profile")}<select value={selected} onChange={e=>{
    const row=options.find(r=>r.id===e.target.value);
    if(row){select(row.id);apply(row.preset);}
  }}><option disabled value="">{t("Choose a published profile")}</option>{options.map(row=><option key={row.id} value={row.id}>{row.preset.name} · {row.preset.deviceType}</option>)}</select></label>;
}
