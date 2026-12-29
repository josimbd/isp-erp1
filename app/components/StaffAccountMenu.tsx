import { useEffect, useRef } from "react";

type Props = {
  canManageTeam?:boolean; name:string; roleLabel:string; photoId:number|null;
  t:(text:string)=>string;
};

export function StaffAccountMenu({canManageTeam,name,roleLabel,photoId,t}:Props) {
  const menu=useRef<HTMLDetailsElement>(null);
  const trigger=useRef<HTMLElement>(null);
  const title=t("My Profile");
  const photoUrl=photoId?"/api/hrm/staff-document/"+photoId+"?selfPhoto=1":null;

  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{
      if(menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open=false;
    };
    document.addEventListener("pointerdown",dismiss);
    return ()=>document.removeEventListener("pointerdown",dismiss);
  },[]);

  return <>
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
