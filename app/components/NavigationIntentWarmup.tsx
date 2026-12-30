import {useContext,useEffect} from "react";
import {matchRoutes,UNSAFE_DataRouterContext,UNSAFE_FrameworkContext} from "react-router";
import {navigationIntentPath,preloadModulePath} from "../lib/navigation-warmup";

const selector="#staff-sidebar nav a[href], .j-topbar nav a[href], .j-staff-dock a[href]";

export function NavigationIntentWarmup({enabled}:{enabled:boolean}){
  const routerContext=useContext(UNSAFE_DataRouterContext),framework=useContext(UNSAFE_FrameworkContext);
  useEffect(()=>{
    if(!enabled||!routerContext||!framework)return;
    const {router}=routerContext,{manifest}=framework;
    const connection=(navigator as Navigator&{connection?:{saveData?:boolean;effectiveType?:string}}).connection;
    if(connection?.saveData||["slow-2g","2g"].includes(connection?.effectiveType||""))return;
    if(!document.createElement("link").relList.supports("modulepreload"))return;
    const warmed=new Set<string>();
    let scheduled:number|undefined;
    let target:HTMLAnchorElement|null=null;
    function cancel(){window.clearTimeout(scheduled);scheduled=undefined;target=null;}
    function intent(event:Event){
      const link=event.target instanceof Element?event.target.closest<HTMLAnchorElement>(selector):null;
      if(!link||link===target||link.target&&link.target!=="_self"||link.hasAttribute("download"))return;
      cancel();target=link;
      scheduled=window.setTimeout(()=>{
        if(document.hidden||!link.isConnected||!link.getClientRects().length||link.closest("[hidden],[inert],[aria-hidden=true]")||getComputedStyle(link).visibility!=="visible")return;
        const box=link.getBoundingClientRect();
        if(box.right<=0||box.bottom<=0||box.left>=window.innerWidth||box.top>=window.innerHeight)return;
        const path=navigationIntentPath(link.href,location.origin,location.pathname);
        if(!path)return;
        const matches=matchRoutes(router.routes,path,router.basename);
        if(!matches)return;
        let added=0, total=document.querySelectorAll("link[data-erp-intent-warmup]").length;
        for(const match of matches){
          const route=manifest.routes[match.route.id];
          if(!route)continue;
          for(const asset of [route.module,...(route.imports??[])]){
            const href=preloadModulePath(asset,location.origin);
            if(!href||warmed.has(href)||warmed.size>=96||total>=96||added>=16)continue;
            warmed.add(href);
            if(Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')).some(existing=>existing.href===href))continue;
            const el=document.createElement("link");
            el.rel="modulepreload";el.href=href;el.crossOrigin="anonymous";el.dataset.erpIntentWarmup="";
            if(manifest.sri&&typeof manifest.sri==="object"&&manifest.sri[asset])el.integrity=manifest.sri[asset];
            document.head.appendChild(el);added++;total++;
          }
        }
      },100);
    }
    function leave(event:Event){
      const related=(event as MouseEvent|FocusEvent).relatedTarget;
      if(target&&related instanceof Node&&target.contains(related))return;
      if(target&&event.target instanceof Node&&target.contains(event.target))cancel();
    }
    document.addEventListener("pointerover",intent);
    document.addEventListener("focusin",intent);
    document.addEventListener("pointerout",leave);
    document.addEventListener("focusout",leave);
    document.addEventListener("visibilitychange",cancel);
    return ()=>{
      cancel();
      document.removeEventListener("pointerover",intent);
      document.removeEventListener("focusin",intent);
      document.removeEventListener("pointerout",leave);
      document.removeEventListener("focusout",leave);
      document.removeEventListener("visibilitychange",cancel);
    };
  },[enabled,routerContext,framework]);
  return null;
}
