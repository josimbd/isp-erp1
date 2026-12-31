import {Link,useLocation} from "react-router";
import {defaultMenu,destinations,routeKey} from "../lib/ui-catalog";
import {canonicalRoute,menuNodes} from "../lib/sidebar-menu";
import {networkSections,clientMonitoringLink} from "../lib/ui-navigation";
import type {UiNavItem} from "../lib/ui-types";
import {PublishedMenu} from "./PublishedUi";
import "./network-management-nav.css";

// The legacy shell has no server-projected menu. Apply its existing route permissions
// to the same catalog tree used by the published sidebar.
const networkView=["network.view"];
const routerView=["network.mikrotik.view","network.mikrotik.manage"];
const opticalView=["network.olt.view"];
const opticalOrSwitch=["network.olt.view","network.switch.view"];
const packetLoss=[...networkView,...routerView];
const fallbackPermissions:Record<string,readonly string[]>={
  "/network":networkView, "/network/ip-management":networkView, "/network/traffic-analytics":networkView,
  "/modules/mikrotik":routerView, "/modules/mikrotik/telemetry/live":routerView,
  "/network/packet-loss":packetLoss,
  "/network/devices":[...networkView,...opticalOrSwitch,"network.mikrotik.view"],
  "/network/vpn-nodes":[],
  "/network/traffic-graphs":[...opticalOrSwitch,"network.mikrotik.view"],
  "/network/olt-switch":opticalOrSwitch, "/network/olt-router-discovery":opticalOrSwitch, "/network/router-topology":opticalOrSwitch,
  "/network/olt-dashboard":opticalView, "/network/olt-snmp-monitoring":opticalView, "/network#olt-topology-details":opticalView,
  "/modules/olts":[...opticalView,"network.olt.manage"], "/modules/switches":["network.switch.view","network.switch.manage"],
  "/network/collector/ubuntu":[], "/network/nms":["network.nms.view"], "/network/ftth-gis":["network.nms.view"], "/network/online-clients":["customers.view","customers.list"]
};

export function isNetworkManagementPath(pathname:string){
  return pathname.startsWith("/network/")||pathname==="/network"||pathname.startsWith("/modules/mikrotik")||
    ["/modules/olts","/modules/switches","/modules/network"].includes(pathname);
}
type NavigationProps={allowed:(path:string)=>boolean;role:string|null|undefined;permissions:readonly string[];lang:"en"|"bn"};
export function networkMenuForStaff({allowed,role,permissions}:Omit<NavigationProps,"lang">):UiNavItem[]{
  if(!role)return [];
  const network=defaultMenu().find(item=>item.key==="nav0.4");
  if(!network)return [];
  const admin=role==="admin"||role==="super_admin"||permissions.includes("*");
  function project(item:UiNavItem):UiNavItem[] {
    const path=item.routeKey&&destinations[item.routeKey]?.path;
    const required=path&&fallbackPermissions[path];
    const canVisit=path&&required&&allowed(path)&&(path==="/network/collector/ubuntu"?role==="super_admin":path==="/network/vpn-nodes"?role==="admin"||role==="super_admin":admin||required.some(p=>permissions.includes(p)));
    const children=item.children.flatMap(project);
    return canVisit||children.length?[{...item,routeKey:canVisit?item.routeKey:null,children}]:[];
  }
  return project(network);
}
export function NetworkManagementNav(props:NavigationProps){
  return <PublishedMenu items={networkMenuForStaff(props)} lang={props.lang}/>;
}

// One reusable subtab bar wraps the existing route content. No router/device
// loader or transport is replaced when its navigation group changes.
export function NetworkWorkspaceNav({items,...props}:NavigationProps&{items?:UiNavItem[]}){
  const location=useLocation();
  // Monitoring owns its native list and controls; keep graph navigation in
  // the actual Graphs workspace (sidebar routes are unchanged).
  if(location.pathname.replace(/\/$/,"")===clientMonitoringLink.to)return null;
  const fragment=routeKey(location.pathname+location.hash);
  let current=canonicalRoute(destinations[fragment]?fragment:routeKey(location.pathname.replace(/\/$/,"")||"/"));
  if(["modules-mikrotik-telemetry-setup","modules-mikrotik-telemetry-live"].includes(current))current="modules-mikrotik";
  if(/^\/network\/switch\/[^/]+$/.test(location.pathname))current="modules-switches";
  const network=menuNodes(items??networkMenuForStaff(props)).find(item=>item.key==="nav0.4"||item.children.some(child=>networkSections.some(s=>s.key===child.key)));
  const sections=network?.children.filter(n=>n.visible&&networkSections.some(s=>s.key===n.key))??[];
  const section=sections.find(n=>menuNodes(n.children).some(child=>child.visible&&child.routeKey===current));
  if(!section)return null;
  const links=menuNodes(section.children).filter(n=>n.visible&&n.routeKey&&destinations[n.routeKey]&&props.allowed(destinations[n.routeKey].path));
  if(!links.length)return null;
  return <section className="nm-workspace" data-erp-style="network.workspace" data-network-workspace={section.key}>
    <header className="nm-workspace-header"><div className="nm-workspace-copy"><div className="nm-workspace-eyebrow">{props.lang==="bn"?"নেটওয়ার্ক":"Network"}</div><strong>{section.label[props.lang]||section.label.en}</strong></div></header>
    <nav className="nm-primary" aria-label={props.lang==="bn"?"নেটওয়ার্ক কাজের ট্যাব":"Network workspace tabs"}>
      {links.map(n=><Link key={n.key} data-menu-key={n.key} data-erp-style={"network.tab."+n.key} className={n.routeKey===current?"nm-primary-active":undefined} aria-current={n.routeKey===current?"page":undefined} to={destinations[n.routeKey!].path}>{n.label[props.lang]||n.label.en}</Link>)}
    </nav>
  </section>;
}
