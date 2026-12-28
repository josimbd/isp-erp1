import type {ReactNode} from "react";
import {Link,useRouteLoaderData} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/studio-shell.css";

const studio="/settings/nocode-studio",customizer="/settings/customizer";
type Access={
  canManageTeam?:boolean; sessionPermissions?:string[]; hiddenMenuPaths?:string[];
  platformOwner?:boolean; delegatedStudio?:boolean; showMenuManager?:boolean;
};
const sections=[
  ["brand","Brand & Colors","ব্র্যান্ড ও রং",customizer,"M12 3a9 9 0 1 0 0 18c2 0 3-2 2-3.5S14 15 16 15h2a4 4 0 0 0 4-4C22 6 17 3 12 3ZM7 11h.2M10 7h.2M15 7h.2M18 10h.2"],
  ["menu","Menus & Sidebar","মেনু ও সাইডবার",studio+"?tab=menu","M4 4h16v16H4zM9 4v16M12 9h5M12 13h4"],
  ["card","Dashboard Cards","ড্যাশবোর্ড কার্ড",studio+"?tab=card","M3 4h7v9H3zM14 4h7v5h-7zM3 17h7v3H3zM14 13h7v7h-7z"],
  ["field","Form & Table Builder","ফর্ম ও টেবিল",studio+"?tab=field","M3 4h18v16H3zM3 9h18M3 14h18M10 9v11"],
  ["access","3-Tier Permissions","তিন স্তরের অনুমতি","/team-access","M12 3 4 6v5q0 6 8 10 8-4 8-10V6zM9 12l2 2 4-5"]
] as const;
type Section=typeof sections[number][0];

export function studioSections(active:Section,root:Access|undefined,narrow=false){
  const hidden=new Set(root?.hiddenMenuPaths);
  const can=(key:string)=>root?.sessionPermissions?.some(p=>p==="*"||p===key);
  const wide=root?.platformOwner||root?.delegatedStudio;
  const onStudio=active!=="brand"&&active!=="access";
  return sections.filter(([id,,,to])=>{
    if(narrow||hidden.has(to.split("?")[0]))return false;
    if(id==="access")return !!root?.canManageTeam;
    if(id==="brand")return active==="brand"||!!(wide&&can("ui.customize"));
    return onStudio||!!(wide&&can("ui.customize")&&can("ui.publish"));
  });
}

export function StudioShell({active,title,actions,children,extra,narrow=false,dirty=false}:{
  active:Section;title?:string;actions?:ReactNode;children:ReactNode;extra?:ReactNode;narrow?:boolean;dirty?:boolean;
}){
  const root=useRouteLoaderData("root") as Access|undefined;
  const bn=useUiLanguage().language==="bn",lang=bn?2:1;
  const visible=studioSections(active,root,narrow);
  return <main className="pg-page studio-shell">
    <header className="pg-toolbar"><h1>{bn?"ইআরপি সাজান":"Customize ERP"}</h1>{extra}</header>
    <div className="pg-split">
      {visible.length>0&&<nav className="pg-master" aria-label={bn?"বিভাগ":"Sections"}>
        <div className="pg-master-title"><strong>{bn?"সেটিংস":"Settings"}</strong></div>
        {visible.map(row=><Link key={row[0]} className="pg-list-item" to={row[3]}
          aria-current={active===row[0]?"page":undefined}
          onClick={e=>{
            if(dirty&&!e.ctrlKey&&!e.metaKey&&!window.confirm(bn?"পরিবর্তন না রেখেই অন্য পাতায় যাবেন?":"Leave without saving your changes?"))e.preventDefault();
          }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={row[4]}/></svg>
          <span className="pg-list-name"><strong>{row[lang]}</strong></span>
        </Link>)}
      </nav>}
      <section className="pg-detail">
        <header className="pg-detail-head"><h2>{title??sections.find(row=>row[0]===active)?.[lang]}</h2>{actions}</header>
        {children}
      </section>
    </div>
  </main>;
}
