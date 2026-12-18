import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import "../styles/management-workspace.css";

export type ManagementView = { id:string; label:string; to:string; status?:string; description?:string; icon?:ReactNode };

/** Actual route links and a single detail pane; consumers own permission checks and data loading. */
export function ManagementWorkspace({ title, views, active, searchLabel, emptyLabel, backLabel, children }: {
  title:string;
  views:readonly ManagementView[];
  active?:string;
  searchLabel:string;
  emptyLabel:string;
  backLabel:string;
  children:ReactNode;
}) {
  const [query,setQuery]=useState("");
  const [listOpen,setListOpen]=useState(!active);
  const previous=useRef(active);
  const focusDetail=useRef<string|null>(null);
  const focusDirectory=useRef(false);
  const panel=useRef<HTMLElement>(null);
  const search=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(previous.current!==active){
      setListOpen(!active);
      previous.current=active;
    }
  },[active]);
  useEffect(()=>{
    // Focus only after React has committed which pane is actually visible.
    if(!listOpen&&active&&focusDetail.current===active){
      focusDetail.current=null;
      panel.current?.focus();
    }
    if(listOpen&&focusDirectory.current){
      focusDirectory.current=false;
      const directory=search.current?.parentElement;
      (directory?.querySelector<HTMLInputElement>("input")??directory?.querySelector<HTMLAnchorElement>('[aria-current="page"]')??directory?.querySelector<HTMLAnchorElement>('a'))?.focus();
    }
  },[active,listOpen]);
  const needle=query.trim().toLocaleLowerCase();
  const shown=views.filter(({label,status,description})=>[label,status,description].some(v=>v?.toLocaleLowerCase().includes(needle)));
  return <section className="ops-manager" aria-label={title} data-manager-mobile-pane={listOpen?"list":"detail"}>
    <nav className="ops-manager-directory" aria-label={title} data-section-key="management-directory">
      <div ref={search}>{views.length>2&&<UnifiedSearchBar value={query} placeholder={searchLabel} onQuery={setQuery}/>}</div>
      <ul>
        {shown.map(view=><li key={view.id}>
          <Link to={view.to} aria-current={view.id===active?"page":undefined} data-menu-key={view.id} onClick={event=>{
            if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
            if(view.id===active&&!listOpen)panel.current?.focus();
            else{
              focusDetail.current=view.id;
              if(view.id===active)setListOpen(false);
            }
          }}>
            <span className="ops-manager-row-title">{view.icon&&<span aria-hidden="true">{view.icon}</span>}{view.label}</span>
            {view.status&&<small className="ops-manager-status">{view.status}</small>}
            {view.description&&<small>{view.description}</small>}
          </Link>
        </li>)}
      </ul>
      {!shown.length&&<p role="status">{emptyLabel}</p>}
    </nav>
    <section ref={panel} tabIndex={-1} className="ops-manager-panel" data-section-key="management-detail" aria-label={views.find(view=>view.id===active)?.label??title}>
      <button className="ops-manager-back" type="button" onClick={()=>{
        focusDirectory.current=true;
        setListOpen(true);
      }}>{backLabel}</button>
      {children}
    </section>
  </section>;
}
