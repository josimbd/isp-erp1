import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { ClientFieldIcon } from "./ClientFormPresentation";
import { CustomerFieldMessage } from "./CustomerFieldIssues";
import type {CustomerConnector} from "../lib/customer-onboarding-options.server";

export function EmployeeChoice({name,label,staff,selectLabel,required,initial=[],identity}: {
  name: string;
  label: string;
  staff: (string|CustomerConnector)[];
  selectLabel: string;
  required: boolean;
  initial?: string[];
  identity?:{initialIds?:number[];previous?:string;unresolved?:boolean};
}) {
  const {t} = useUiLanguage();
  const options=staff.map(person=>typeof person==="string"?{key:person,name:person,id:null,ambiguous:false}:{key:String(person.id),name:person.name,id:person.id,ambiguous:person.ambiguous});
  const [selected,setSelected]=useState(()=>identity?options.filter(p=>p.id!==null&&identity.initialIds?.includes(p.id)).map(p=>p.key):initial);
  const [dirty,setDirty]=useState(!identity?.previous);
  const [replace,setReplace]=useState(!identity?.unresolved);
  const chosen=options.filter(p=>selected.includes(p.key));
  const names=identity?.previous&&!dirty?initial:chosen.map(p=>p.name);
  const display=(person:typeof options[number])=>person.ambiguous&&person.id!==null?person.name+" (#"+person.id+")":person.name;
  function choose(values:string[]){setDirty(true);setSelected(values);}
  const [query, setQuery] = useState("");
  const picker = useRef<HTMLDetailsElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const canSelectAll=options.length>0&&options.length<=10&&options.map(p=>p.name).join("; ").length<=150;

  useEffect(() => {
    const details = picker.current;
    if (!details) return;
    function closeOutside(event: PointerEvent) {
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) details.open = false;
    }
    const doc = details.ownerDocument;
    function placePicker() {
      if (!details?.open) return;
      const rect = details.querySelector("summary")?.getBoundingClientRect();
      const panel = details.querySelector<HTMLElement>(".client-employee-panel");
      if (!rect || !panel) return;
      const viewport = doc.defaultView?.innerHeight ?? 0;
      details.dataset.placement = viewport - rect.bottom < panel.offsetHeight && rect.top > viewport - rect.bottom ? "above" : "below";
    }
    details.addEventListener("toggle", placePicker);
    doc.defaultView?.addEventListener("resize", placePicker);
    doc.addEventListener("scroll", placePicker, true);
    doc.addEventListener("pointerdown", closeOutside, true);
    return () => {
      details.removeEventListener("toggle", placePicker);
      doc.defaultView?.removeEventListener("resize", placePicker);
      doc.removeEventListener("scroll", placePicker, true);
      doc.removeEventListener("pointerdown", closeOutside, true);
    };
  }, []);

  function closePicker() {
    if (!picker.current) return;
    picker.current.open = false;
    picker.current.querySelector("summary")?.focus();
  }

  return <fieldset className="client-employees">
    <legend><ClientFieldIcon field={name}/>{label}{required && <em className="client-required"> *</em>}</legend>
    <details ref={picker} onToggle={event => {
      if (!event.currentTarget.open) setQuery("");
    }} onKeyDown={event => {
      if (event.key === "Escape" && event.currentTarget.open) {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
      }
      if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type === "search") {
        event.preventDefault();
      }
    }}>
      <summary aria-label={label} data-validation-field={name}>
        {identity?.unresolved&&!replace&&initial.length?initial.map((person,i)=><span className="client-employee-chip" key={i}>{person}</span>):
          chosen.length?chosen.map(person=><span className="client-employee-chip" key={person.key}><button type="button" className="client-employee-remove" aria-label={t("Remove")+" "+display(person)} onClick={event=>{event.preventDefault();event.stopPropagation();choose(selected.filter(key=>key!==person.key));}}>×</button>{display(person)}</span>):selectLabel}
      </summary>
      <div className="client-employee-panel">
        {identity?.unresolved&&!replace?<div><small>{t("Existing assignment has no verified staff identity. Keep it or replace explicitly.")}</small><button type="button" onClick={()=>{setReplace(true);choose([]);}}>{t("Replace assignment")}</button></div>:<>
        <input type="search" aria-label={t("Search staff")} placeholder={t("Search staff")} value={query} onChange={event=>setQuery(event.currentTarget.value)}/>
        <div className="client-employee-options">
          {!options.some(person=>display(person).toLocaleLowerCase().includes(term))&&<small>{t("No available employees")}</small>}
          {!term&&canSelectAll&&<label><input type="checkbox" checked={options.every(p=>selected.includes(p.key))}
            onChange={event=>choose(event.currentTarget.checked?options.map(p=>p.key):[])}/>{t("Select All")}</label>}
          {options.map(person=><label key={person.key} hidden={!display(person).toLocaleLowerCase().includes(term)}>
            <input type="checkbox" name={name} value={person.name} checked={selected.includes(person.key)}
              disabled={!selected.includes(person.key)&&(selected.length>=10||[...chosen.map(p=>p.name),person.name].join("; ").length>150)}
              onChange={event=>choose(event.target.checked?[...selected,person.key]:selected.filter(key=>key!==person.key))}/>
            {display(person)}
          </label>)}
        </div></>}
        <button type="button" onClick={closePicker}>{t("Done")}</button>
      </div>
    </details>
    {identity&&<><input type="hidden" name={name+"_mode"} value={dirty?"replace":"preserve"}/>
      {identity.previous&&<input type="hidden" name={name+"_previous"} value={identity.previous}/>}
      {dirty&&chosen.flatMap(person=>person.id===null?[]:[<input key={person.key} type="hidden" name={name+"_staff_id"} value={person.id}/>])}</>}
    <CustomerFieldMessage name={name} value={names}/>
  </fieldset>;
}
