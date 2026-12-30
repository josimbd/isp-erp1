import { useEffect, useRef, useState } from "react";
import "./staff-fullscreen.css";

type Props = {
  canManageTeam?:boolean; name:string; roleLabel:string; photoId:number|null;
  t:(text:string)=>string;
};

export function StaffAccountMenu({canManageTeam,name,roleLabel,photoId,t}:Props) {
  const menu=useRef<HTMLDetailsElement>(null);
  const trigger=useRef<HTMLElement>(null);
  const title=t("My Profile");
  const [display,setDisplay]=useState({supported:false,desktop:false,active:false});
  const [displayError,setDisplayError]=useState(false);
  const displayBusy=useRef(false);
  useEffect(()=>{
    const media=window.matchMedia("(min-width:1101px) and (min-device-width:761px)");
    const update=()=>setDisplay({
      supported:document.fullscreenEnabled===true&&typeof document.documentElement.requestFullscreen==="function"&&typeof document.exitFullscreen==="function",
      desktop:media.matches,active:!!document.fullscreenElement,
    });
    update();
    media.addEventListener("change",update);
    document.addEventListener("fullscreenchange",update);
    return ()=>{
      media.removeEventListener("change",update);
      document.removeEventListener("fullscreenchange",update);
    };
  },[]);
  const fullscreenLabel=t(display.active?"Exit full screen":"Full screen");
  async function toggleFullscreen(){
    if(displayBusy.current||!display.supported)return;
    displayBusy.current=true;setDisplayError(false);
    try{
      if(document.fullscreenElement)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    }catch{setDisplayError(true);}
    finally{displayBusy.current=false;}
  }
  const photoUrl=photoId?"/api/hrm/staff-document/"+photoId+"?selfPhoto=1":null;

  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{
      if(menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open=false;
    };
    document.addEventListener("pointerdown",dismiss);
    return ()=>document.removeEventListener("pointerdown",dismiss);
  },[]);

  return <>
    {display.supported&&display.desktop&&<button type="button" className="j-top-icon j-fullscreen-control" data-menu-key="header-fullscreen" aria-label={fullscreenLabel} title={displayError?t("Full screen unavailable"):fullscreenLabel} aria-pressed={display.active} onClick={()=>void toggleFullscreen()}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={display.active?"M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5":"M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"}/></svg>
    </button>}
    {displayError&&<span className="j-fullscreen-status" role="status">{t("Full screen unavailable")}</span>}
    <details className="j-account-menu" ref={menu} onKeyDown={event=>{
      if(event.key==="Escape" && menu.current?.open){menu.current.open=false;trigger.current?.focus();}
    }} onBlur={event=>{
      if(event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open=false;
    }}>
      <summary data-menu-key="staff-account" className="j-account-button" ref={trigger} aria-label={t("Account")}>
        {photoUrl && <img className="j-staff-photo" key={photoUrl} src={photoUrl} alt="" onError={event=>{event.currentTarget.hidden=true;}}/>}
        <span className="j-avatar-letter" aria-hidden="true">{Array.from(name?.trim()||t("Account"))[0].toUpperCase()}</span>
      </summary>
      <div className="j-account-dropdown">
        <div className="j-account-identity"><strong>{name}</strong><small>{roleLabel}</small></div>
        <a href="/my-profile">{title}</a>
        {display.supported&&!display.desktop&&<button type="button" className="j-fullscreen-menu" data-menu-key="header-fullscreen" aria-pressed={display.active} onClick={()=>void toggleFullscreen()}>{fullscreenLabel}</button>}
        {canManageTeam&&<a href="/team-access">{t("Team access")}</a>}
        <form className="j-logout" action="/api/logout" method="post" onSubmit={async event=>{
          event.preventDefault();
          try { await fetch("/api/logout",{method:"POST",credentials:"same-origin",cache:"no-store"}); }
          finally { window.location.replace("/login"); }
        }}><button type="submit">{t("Logout")}</button></form>
      </div>
    </details>

  </>;
}
