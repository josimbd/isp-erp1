import {useState} from "react";
import {hardwareRights} from "../lib/hardware-permissions";
import {useUiLanguage} from "../lib/use-ui-language";

const groups={switch:"Switch",mikrotik:"MikroTik",olt:"OLT / ONU",collector:"Collector"} as const;
export function HardwareMatrix({grants,creating}:{grants:string[];creating:boolean}) {
 const {t}=useUiLanguage();
 const [initial]=useState(()=>new Set(grants)),[selected,setSelected]=useState(()=>new Set(grants));
 const changed=selected.size!==initial.size||[...selected].some(right=>!initial.has(right));
 return <fieldset className="hardware-matrix"><legend>{t("Hardware permissions")}</legend>
  {/* Ordinary detail edits must not rewrite an unchanged permission policy. */}
  {(creating||changed)&&<input type="hidden" name="hardware_matrix" value="1"/>}
  {Object.entries(groups).map(([kind,title])=><fieldset key={kind}><legend>{t(title)}</legend>
   {Object.entries(hardwareRights).filter(([key])=>key.startsWith(kind+".")).map(([key,label])=>
    <label key={key}><input type="checkbox" role="switch" name="rights" value={key} checked={selected.has(key)}
      onChange={e=>{const checked=e.target.checked;setSelected(previous=>{const next=new Set(previous);if(checked)next.add(key);else next.delete(key);return next;});}}/>
      {t(label.split(/ · | - /).at(-1)??label)}</label>)}
  </fieldset>)}
 </fieldset>;
}
