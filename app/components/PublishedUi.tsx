import {groupSidebar} from "../../src/config/sidebarMenuConfig";
import {ModuleHealth} from "./ModuleHealth";
import {Link,NavLink, useLocation} from "react-router";
import {canonicalRoute,isRetiredSidebarRoute} from "../lib/sidebar-menu";
import {destinations,iconText,label,routeKey,type StaffUi} from "../lib/ui-catalog";
import type {UiNavItem,UiPaint,UiTheme} from "../lib/ui-types";
import {clientMonitoringLink,inactivePendingClientsLink,clientLifecycleLinks,clientLifecycleStatus,networkSections} from "../lib/ui-navigation";
import {inventoryPanelAtLocation,inventoryPanelHref,inventoryPanelPolicyKey,inventoryPanels} from "../lib/inventory-navigation";
type Lang="en"|"bn";
const shadows={none:"none",soft:"0 2px 8px #14273d15",medium:"0 5px 16px #14273d24",deep:"0 10px 30px #14273d35"};
export function paintStyle(p:UiPaint){return {background:p.fill==="inherit"?undefined:p.fill==="solid"?p.color:"linear-gradient("+p.angle+"deg,"+p.color+","+p.gradientEnd+")",borderColor:p.border,borderRadius:p.radius,boxShadow:shadows[p.shadow]};}
export function themeVariables(theme:UiTheme,mode:"light"|"dark"){
 const palette=(theme.presets.find(p=>p.key===theme.activePreset)||theme.presets[0])[mode];
 return Object.fromEntries([...Object.entries(palette).map(([k,v])=>["--erp-"+k,v]),["--erp-font",theme.typography.fontFamily],...(["body","heading","cardNumber","table"] as const).flatMap(k=>[["--erp-"+k+"-size",theme.typography[k].size+"px"],["--erp-"+k+"-weight",String(theme.typography[k].weight)]])]) as React.CSSProperties;
}
// Move only the visible sidebar entry. Its saved identity, permissions and
// original Network workspace tab all come from the same projected node.
function clientSidebar(items:UiNavItem[]){
 let clients:UiNavItem|undefined,monitoring:UiNavItem|undefined;
 function find(nodes:UiNavItem[]){
   for(const n of nodes){
     if(!n.visible)continue;
     if(n.routeKey==="customers")clients=n;
     if(n.routeKey===routeKey(clientMonitoringLink.to))monitoring=n;
     find(n.children);
   }
 }
 find(items);
 if(!clients||!monitoring)return items;
 const entry=monitoring;
 function place(nodes:UiNavItem[]):UiNavItem[]{
   return nodes.filter(n=>n!==entry).map(n=>{
     if(!n.children.length&&n!==clients)return n;
     const children=place(n.children);
     return {...n,children:n===clients?[entry,...children]:children};
   });
 }
 return place(items);
}
type StaffDirectory={sections:UiNavItem[];analyzer:boolean;health:boolean;licenses:boolean;payments:boolean};
export function PublishedMenu({items,lang,activeRouteKey,directory}:{items:UiNavItem[];lang:Lang;activeRouteKey?:string;directory?:StaffDirectory}){
 const location=useLocation();
 const fragment=routeKey(location.pathname+location.hash);
 const panel=inventoryPanels.find(item=>item.id===inventoryPanelAtLocation(location.pathname,location.search));
 const current=activeRouteKey??(panel?inventoryPanelPolicyKey(panel.policyPath):canonicalRoute(destinations[fragment]?fragment:routeKey(location.pathname.replace(/\/$/,"")||"/")));
 function containsCurrent(node:UiNavItem):boolean {
   if(!node.visible)return false;
   if(node.routeKey==="modules-mikrotik"&&["modules-mikrotik-telemetry-setup","modules-mikrotik-telemetry-live"].includes(current))return true;
   return node.routeKey===current || node.children.some(containsCurrent);
 }
 function render(n:UiNavItem):React.ReactElement[] {
 if(!n.visible)return [];
 if(networkSections.some(section=>section.key===n.key)){
   const first=(nodes:UiNavItem[]):UiNavItem|undefined=>{
     for(const child of nodes){if(!child.visible)continue;if(child.routeKey&&!isRetiredSidebarRoute(child.routeKey)&&destinations[child.routeKey])return child;const nested=first(child.children);if(nested)return nested;}
   };
   const entry=first(n.children),href=entry?.routeKey&&destinations[entry.routeKey]?.path;
   if(!href)return [];
   const active=containsCurrent(n);
   return [<Link key={n.key} data-menu-key={n.key} data-network-section={n.key} className={active?"active":undefined} aria-current={active?"page":undefined} to={href}><span className="j-nav-icon" aria-hidden="true">{iconText[n.icon]||"◦"}</span>{n.label[lang]||n.label.en}</Link>];
 }
 const path=n.routeKey&&destinations[n.routeKey]?.path;
 const lifecycle=clientLifecycleStatus(location.pathname,location.search||"");
 const renderLifecycle=(entry:UiNavItem,status:"pending"|"inactive")=>{
   const item=clientLifecycleLinks[status],active=lifecycle===status;
   return <Link key={entry.key+"."+status} data-menu-key={entry.key} data-client-lifecycle={status} to={item.to}
     className={active?"active":undefined} aria-current={active?"page":undefined}><span className="j-nav-icon" aria-hidden="true">{iconText[entry.icon]||"◦"}</span>{lang==="bn"?item.bn:item.label}</Link>;
 };
 // Preserve the old combined destination as a bookmark, not a duplicate menu.
 if(path===inactivePendingClientsLink.to)return [renderLifecycle(n,"pending"),renderLifecycle(n,"inactive")];
 const clientChildren=path==="/customers"?new Map(n.children.filter(child=>child.visible&&child.routeKey).map(child=>[destinations[child.routeKey!]?.path,child])):null;
 const corePaths=["/customers/requests","/customers/new",inactivePendingClientsLink.to,clientMonitoringLink.to,"/customers/left"];
 const children=n.children.filter(child=>!clientChildren||!corePaths.includes(child.routeKey?destinations[child.routeKey]?.path||"":"")).flatMap(render);
 if(directory&&n.key==="section.billing.settings"&&directory.payments&&includes(items,"payments"))
   children.push(<Link key="payment-gateways" to="/payments?tab=gateways">{lang==="bn"?"পেমেন্ট গেটওয়ে":"Payment Gateways"}</Link>);
 if(directory&&n.key==="section.communication.settings"&&includes(items,"modules-sms"))
   children.push(<Link key="sms-controls" to="/modules/sms#master-sms">{lang==="bn"?"এসএমএস ও হোয়াটসঅ্যাপ":"SMS & WhatsApp"}</Link>);
 if(isRetiredSidebarRoute(n.routeKey))return children;
 const inventory=inventoryPanels.find(panel=>panel.policyPath===path);
 const route=inventory?inventoryPanelHref(inventory.id):path==="/settings/customizer"?path+"?tab=menu":path;
 const name=n.label[lang]||n.label.en;
 const active=n.routeKey===current;
 const linkProps={className:active?"active":undefined,"aria-current":active?"page" as const:undefined};
 const text=<><span className="j-nav-icon" aria-hidden="true">{iconText[n.icon]||"◦"}</span>{name}</>;
 if(!children.length&&!clientChildren?.size)return route?[<Link key={n.key} {...linkProps} data-menu-key={n.key} to={route}>{text}</Link>]:[];
 const overview=path==="/customers"?label("Client List")[lang]
   :path==="/billing/list"?label("Billing List")[lang]
   :path==="/network"?label("Network Diagram")[lang]
   :path==="/modules/mikrotik"?label("Router Agent Create / Manage")[lang]
   :path==="/modules/olts"?label("OLT Settings & Devices")[lang]
   :path==="/modules/settings"?(lang==="bn"?"অ্যাডমিন ও নিরাপত্তা":"Admin & Security")
   :(lang==="bn"?"সারসংক্ষেপ":"Overview");
 return [<details key={n.key} className="j-nav-parent" open={containsCurrent(n)}>
   <summary data-menu-key={n.key}>{text}</summary>
   <div className="j-subnav">
     {clientChildren&&(["/customers/requests","/customers/new"] as const).flatMap(path=>{const child=clientChildren.get(path);return child?render(child):[]})}
     {clientChildren?.has(inactivePendingClientsLink.to)&&renderLifecycle(clientChildren.get(inactivePendingClientsLink.to)!,"pending")}
     {route && <Link {...linkProps} to={route}>{overview}</Link>}
     {clientChildren?.has(clientMonitoringLink.to)&&render(clientChildren.get(clientMonitoringLink.to)!)}
     {clientChildren?.has(inactivePendingClientsLink.to)&&renderLifecycle(clientChildren.get(inactivePendingClientsLink.to)!,"inactive")}
     {clientChildren?.has("/customers/left")&&render(clientChildren.get("/customers/left")!)}
     {children}
   </div>
 </details>];
 }
 const visible=clientSidebar(items);
 if(!directory)return <>{visible.flatMap(render)}</>;
 const groups=groupSidebar(visible,directory.sections,destinations);
 function includes(nodes:UiNavItem[],key:string):boolean{
   return nodes.some(n=>n.visible&&(n.routeKey===key||includes(n.children,key)));
 }
 const bn=lang==="bn";
 return <>{groups.map(group=>{
   const links=group.items.flatMap(render);
   if(!links.length)return null;
   return <section className="j-nav-group" key={group.id} data-sidebar-section={group.id}>
     <div className="j-nav-label">{group[lang]}</div>
     {links}
     {group.id==="system"&&directory.licenses&&includes(group.items,"settings-software-subscription")&&
       <Link to="/settings/software-subscription#license-manager">{bn?"লাইসেন্স ও মেয়াদ":"License & Expiry Manager"}</Link>}
     {group.id==="system"&&directory.health&&includes(group.items,"settings-master")&&<ModuleHealth bn={bn}/>}
     {group.id==="system"&&directory.analyzer&&includes(visible,"dashboard")&&
       <Link to="/#overview-heading">{bn?"ইআরপি অ্যানালাইজার":"ERP Analyzer"}</Link>}
   </section>;
 })}</>;
}
export function PageWidgets({ui,path,lang}:{ui:StaffUi;path:string;lang:Lang}){
 const page=routeKey(path);
 return <div className="ui-page-widgets">{ui.widgets.filter(w=>w.visible&&w.renderer==="shortcut"&&w.page===page&&w.sourceKey&&destinations[w.sourceKey]).map(w=><NavLink data-ui-icon={w.style.iconPosition} key={w.key} to={destinations[w.sourceKey!].path} style={{...paintStyle(w.style),"--mob":w.columns.mobile,"--tab":w.columns.tablet,"--desk":w.columns.desktop} as React.CSSProperties}>
 <span aria-hidden="true">{iconText[w.icon]||"↗"}</span><strong>{w.label[lang]||w.label.en}</strong></NavLink>)}{ui.actions.filter(a=>a.visible&&a.page===page).map(a=><NavLink key={a.key} data-erp-style={a.key} className="ui-action-link" to={destinations[a.commandKey].path}>{a.label[lang]}</NavLink>)}</div>;
}
export function PublishedRules({ui,path}:{ui:StaffUi;path:string}){
 const esc=(s:string)=>s.replace(/[^a-zA-Z0-9-]/g,c=>"\\"+c.codePointAt(0)!.toString(16)+" ");
 const rules:string[]=[];
 const table=ui.tables.find(t=>t.key===(path==="/customers"||path===inactivePendingClientsLink.to?"clients":path==="/billing/list"?"billing":""));
 // Field IDs also mark grouped content and nested visibility guards. Apply
 // table density once at the cell, never again to each inner field wrapper.
 if(table)rules.push("th[data-list-col],td[data-list-col],.client-roster-table td[data-roster-group]{padding-block:"+(table.density==="compact"?3:9)+"px!important}");
 for(const w of ui.widgets){if(w.visible&&w.renderer!=="shortcut"&&w.page===routeKey(path))rules.push(':is(.jbd-hero-grid,.jbd-mini-grid,.jbd-chart-grid,.jbd-ops-grid,.jbd-table-grid,div):has(>[data-dash-card="'+esc(w.key)+'"]){grid-template-columns:repeat(12,minmax(0,1fr))!important}');}
 for(const h of ui.helpLocations)if(!h.visible&&h.page===routeKey(path))rules.push('[data-help-location="'+esc(h.location)+'"]{display:none!important}');
 // Explicit item colours outrank shared chrome defaults; legacy per-item overrides retain their two-ID priority.
 for(const o of ui.appearanceOverrides)if(o.page===routeKey(path))rules.push('.j-shell[data-theme="'+o.mode+'"]:not(#erp-theme-priority) [data-erp-style="'+esc(o.target)+'"]{'+[o.text&&"color:"+o.text,o.background&&"background:"+o.background,o.border&&"border-color:"+o.border].filter(Boolean).map(x=>x+"!important").join(";")+'}');
 for(const [i,w] of ui.widgets.entries()){if(w.page!==routeKey(path)||w.renderer==="shortcut")continue;
 const sel='[data-dash-card="'+esc(w.key)+'"]';if(!w.visible){rules.push(sel+"{display:none!important}");continue;}
 const style=paintStyle(w.style);
 rules.push(sel+'{order:'+i+'!important;grid-column:span '+w.columns.desktop+';border-radius:'+style.borderRadius+'px!important;border-color:'+style.borderColor+'!important;box-shadow:'+style.boxShadow+'!important;'+(style.background?'--erp-widget-paint:'+style.background+';background:'+style.background+'!important':'')+'}');
 rules.push('@media(max-width:950px){'+sel+'{grid-column:span '+w.columns.tablet+'}}@media(max-width:650px){'+sel+'{grid-column:span '+w.columns.mobile+'}}');}
 return <style>{rules.join("\n")}</style>;
}

