import { useEffect, useState } from "react";

type CardPreference = { visible?: boolean; color?: string };
type CardPreferences = Record<string, CardPreference>;
export type DashboardCardChoice = { id:string; label:string; extra?:boolean; quiet?:boolean };

const colors = [
  ["", "Default"], ["blue", "Blue"], ["green", "Green"], ["purple", "Purple"],
  ["amber", "Amber"], ["rose", "Rose"], ["teal", "Teal"]
] as const;

export function useDashboardCardPreferences(staffId:number | string, sharedExtras:string[]) {
  const storageKey = "jupiter-dashboard-layout:" + staffId;
  const [prefs,setPrefs] = useState<CardPreferences>({});
  useEffect(()=>{
    function read() {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
        setPrefs(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {});
      } catch { setPrefs({}); }
    }
    read();
    const sync = (event:StorageEvent)=>{ if(event.key===storageKey || event.key===null) read(); };
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[storageKey]);
  function update(id:string, patch:CardPreference) {
    let latest = prefs;
    try {
      const stored = localStorage.getItem(storageKey);
      if(stored) {
        const parsed = JSON.parse(stored);
        if(parsed && typeof parsed === "object" && !Array.isArray(parsed)) latest = parsed;
      }
    } catch {}
    const next = {...latest,[id]:{...latest[id],...patch}};
    setPrefs(next);
    try { localStorage.setItem(storageKey,JSON.stringify(next)); } catch {}
  }
  function reset() {
    setPrefs({});
    try { localStorage.removeItem(storageKey); } catch {}
  }
  // A quiet card has no recorded data, or repeats another card. It stays off
  // until this staff member turns it on in Manage Cards.
  function cardProps(id:string, extra=false, quiet=false) {
    return {"data-dash-card":id,"data-card-color":prefs[id]?.color || undefined,
      hidden:!(prefs[id]?.visible ?? (!quiet && (!extra || sharedExtras.includes(id))))};
  }
  return {prefs,update,reset,cardProps};
}

type SettingsTab = "cards"|"extras"|"team"|"menu";
type ChoiceProps = {cards:DashboardCardChoice[]; layout:ReturnType<typeof useDashboardCardPreferences>; tr:(text:string)=>string;
  tab:SettingsTab; onTab:(tab:SettingsTab)=>void; canSetOrder:boolean};
export function CardChoices({cards,layout,tr,tab,onTab,canSetOrder}:ChoiceProps) {
  const showExtras=tab==="extras";
  const group = cards.filter(card=>!!card.extra===showExtras);
  const hasExtras = cards.some(card=>card.extra);
  return <div className="jbd-card-choices">
    <div className="jbd-settings-switch" role="group" aria-label={tr("Dashboard cards")}>
      <button type="button" aria-pressed={tab==="cards"} onClick={()=>onTab("cards")}>{tr("Dashboard cards")}</button>
      {hasExtras && <button type="button" aria-pressed={showExtras} onClick={()=>onTab("extras")}>{tr("Add cards")}</button>}
      {canSetOrder && <button type="button" aria-pressed={tab==="menu"} onClick={()=>onTab("menu")}>{tr("Top menu")}</button>}
      {canSetOrder && <button type="button" aria-pressed={tab==="team"} onClick={()=>onTab("team")}>{tr("Team layout")}</button>}
    </div>
    {(tab==="cards" || showExtras) && <><fieldset aria-label={tr(showExtras?"Add cards":"Dashboard cards")}>
        {group.map(({id,label,quiet})=><div className="jbd-card-choice" key={id}>
          <label><input type="checkbox" checked={!layout.cardProps(id,showExtras,quiet).hidden} onChange={e=>layout.update(id,{visible:e.currentTarget.checked})}/>{tr(label)}</label>
          <select aria-label={tr("Card color")+" · "+tr(label)} value={layout.prefs[id]?.color || ""} onChange={e=>layout.update(id,{color:e.currentTarget.value})}>
            {colors.map(([value,name])=><option key={value} value={value}>{tr(name)}</option>)}
          </select>
        </div>)}
    </fieldset>
    <button type="button" onClick={layout.reset}>{tr("Restore default cards")}</button></>}
  </div>;
}
