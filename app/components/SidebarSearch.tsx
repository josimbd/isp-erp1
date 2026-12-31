import {useEffect, useRef, useState} from "react";
import {ReferenceIcon} from "./ReferenceDesign";

// Search only mounted, authorized menu labels, including the legacy menu.
// Keep the user's expanded sections intact when the filter is cleared.
export function SidebarSearch({bn}:{bn:boolean}){
  const field=useRef<HTMLInputElement>(null);
  const [query,setQuery]=useState("");
  useEffect(()=>{
    const nav=field.current?.closest("aside")?.querySelector("nav");
    const term=query.trim().toLocaleLowerCase();
    if(!nav||!term)return;
    const before=new Map<HTMLDetailsElement,boolean>();
    const matches=(el:Element|null)=>el?.textContent?.toLocaleLowerCase().includes(term);
    const filter=(container:Element,showAll=false):boolean=>{
      let found=false;
      for(const item of Array.from(container.children)){
        if(item.matches("summary,.j-nav-label,style"))continue;
        let show=showAll||!!matches(item);
        if(item instanceof HTMLDetailsElement){
          before.set(item,item.open);
          show=filter(item,showAll||!!matches(item.querySelector(":scope>summary")));
          item.open=show;
        }else if(item.matches("section,.j-subnav,.j-nav-parent-with-landing"))show=filter(item,showAll||item.matches(".j-nav-parent-with-landing")&&!!matches(item.querySelector(":scope>.j-nav-parent-landing")));
        if(!show)item.setAttribute("data-menu-filtered","");
        found ||= show;
      }
      return found;
    };
    filter(nav);
    nav.scrollTop=0;
    return ()=>{
      nav.querySelectorAll("[data-menu-filtered]").forEach(el=>el.removeAttribute("data-menu-filtered"));
      before.forEach((open,details)=>{details.open=open;});
    };
  },[query]);
  return <label className="j-menu-search" data-erp-style="menu-search">
    <ReferenceIcon name="search"/>
    <input type="search" ref={field} aria-label={bn?"মেনু খুঁজুন":"Search menus"} placeholder={bn?"খুঁজুন...":"Search..."}
      value={query} onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{
        if(event.key==="Escape"&&query){event.preventDefault();event.stopPropagation();setQuery("");}
      }}/>
  </label>;
}
