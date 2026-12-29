import { useEffect, useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { SearchGroup } from "../routes/api.global-search";
import { UnifiedSearchBar } from "./UnifiedSearchBar";

export function CustomerSearch({t}:{t:(label:string)=>string}) {
  const id = useId();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState(false);
  const [active, setActive] = useState(-1);
  const [result, setResult] = useState<{term:string; groups:SearchGroup[]; failed?:boolean} | null>(null);
  const term = query.trim();
  const open = focus && term.length >= 2;
  const listId = id + "-results";
  const groups = result?.term === term ? result.groups : [];
  const links = groups.flatMap(group => group.matches);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/global-search?" + new URLSearchParams({q:term}), {signal:controller.signal,cache:"no-store"});
        if (!response.ok) throw new Error();
        const data: {groups:SearchGroup[]} = await response.json();
        if (!controller.signal.aborted) setResult({term,groups:data.groups});
      } catch {
        if (!controller.signal.aborted) setResult({term,groups:[],failed:true});
      }
    }, 220);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [open,term]);
  let position = -1;
  return <div className="j-top-search-wrap" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
  }}>
    <form method="get" action="/search" role="search" aria-label={t("Global search")}
      onSubmit={e => { if (open && links[active]) {e.preventDefault();setFocus(false);navigate(links[active].href);} }}>
      <UnifiedSearchBar name="q" value={query} minLength={2} maxLength={80} required data-global-search
        autoComplete="off" placeholder={t("Search ERP")} aria-label={t("Global search")}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open?listId:undefined}
        aria-activedescendant={open && links[active] ? id+"-"+active : undefined}
        onFocus={()=>setFocus(true)} onChange={e=>{setQuery(e.target.value);setActive(-1);setFocus(true);}}
        onKeyDown={e=>{
          if (e.key === "Escape") {setFocus(false);setActive(-1);return;}
          if (!links.length || !open || !["ArrowDown","ArrowUp"].includes(e.key)) return;
          e.preventDefault();
          const next = e.key === "ArrowDown" ? (active+1)%links.length : (active<=0?links.length-1:active-1);
          setActive(next);
          document.getElementById(id+"-"+next)?.scrollIntoView({block:"nearest"});
        }}/>
      <kbd aria-hidden="true">Ctrl K</kbd>
    </form>
    {open && <div className="j-search-results" id={listId} role="listbox" aria-label={t("Search results")}>
      {result?.term !== term ? <div className="j-search-state" role="status">{t("Searching…")}</div>
        : result.failed ? <div className="j-search-state" role="status">{t("Search unavailable")}</div>
        : !links.length ? <div className="j-search-state" role="status">{t("No matches")}</div>
        : groups.map(group=><div role="group" className="erp-search-group" aria-label={t(group.category)} key={group.category}>
          <strong>{t(group.category)}</strong>{group.matches.map(match=>{
            const index=++position;
            return <Link id={id+"-"+index} role="option" aria-selected={index===active} className="j-search-result"
              key={match.href} to={match.href} onClick={()=>setFocus(false)}>{match.label}</Link>;
          })}
        </div>)}
    </div>}
  </div>;
}
