import {billingSidebarMenu,menuAliases} from "./sidebar-menu";
import defaults from "../../docs/white-label/jupiter-defaults.json";
import type { UiConfig,UiNavItem,UiLabel,UiBrand } from "./ui-types";
import {navGroups,branchContextualLinks,mikrotikDestinations,networkSections,networkContextualLinks,systemHubLink,type NavItem} from "./ui-navigation";
import {translateText} from "../locales";

export const defaultLoginDesign=defaults.branding.loginDesign;
export const defaultUi=()=>structuredClone(defaults) as UiConfig;
export const label=(en:string,bn=translateText(en,"bn")):UiLabel=>({en,bn});
export const routeKey=(path:string)=>path==="/"?"dashboard":path.replace(/^\//,"").replace(/[^a-zA-Z0-9_.:-]/g,"-");
const allRoutes=new Map<string,{path:string;name:string}>();
function catalog(items:NavItem[]){for(const item of items){allRoutes.set(routeKey(item.to),{path:item.to,name:item.label});if(item.children)catalog(item.children);}}
navGroups.forEach(group=>catalog(group.items));
catalog(networkContextualLinks);
catalog(branchContextualLinks);
allRoutes.set(routeKey(systemHubLink.to),{path:systemHubLink.to,name:systemHubLink.label});
allRoutes.set(routeKey("/settings/payments"),{path:"/settings/payments",name:"Payment Gateways"});
// Keep the existing direct destinations for bookmarks, widgets and permissions.
for(const [path,name] of [["/inventory/customers","Customers & Campaigns"],["/settings/enterprise-control","Enterprise Control & Setup"]])
  allRoutes.set(routeKey(path),{path,name});

// Older published layouts can still contain these keys. The staff projection
// retires their links without invalidating the saved layout or its bookmarks.
for(const [path,name] of [["/modules/purchase","Purchase"],["/modules/assets","Assets"],["/modules/sales-service","Sales & Service"]]){
  allRoutes.set(routeKey(path),{path,name});
}
// Preserve published widget destinations and existing bookmarks for the existing telemetry URLs.
for(const tab of mikrotikDestinations.slice(1)){
  allRoutes.set(routeKey(tab.to),{path:tab.to,name:tab.label});
  const path=tab.to+("anchor" in tab?tab.anchor:"");
  allRoutes.set(routeKey(path),{path,name:tab.label});
}
allRoutes.set(routeKey("/modules/network"),{path:"/modules/network",name:"Shared OLT / Switch Device Tools"});
allRoutes.set(routeKey("/network/devices"),{path:"/network/devices",name:"All devices"});
allRoutes.set(routeKey("/network#olt-topology-details"),{path:"/network#olt-topology-details",name:"PON, splitter & ONU topology"});
allRoutes.set(routeKey("/network/packet-loss/targets"),{path:"/network/packet-loss/targets",name:"Ping Targets"});
for(const path of ["/modules/network#router-topology","/network/olt-router-discovery#router-topology"])
  allRoutes.set(routeKey(path),{path:"/network/router-topology",name:"Router Topology"});
for(const [path,name] of [["/network/collector","Vendor MIB & device profiles"],["/network/collector/ubuntu","Collector & Nodes"],["/settings/list-layout/clients","Client list settings"],["/settings/list-layout/billing","Billing list settings"],["/my-profile","My Profile"],["/billing","Invoices"],["/backup-settings","Backup"],["/customers/new","Add New Client"]])allRoutes.set(routeKey(path),{path,name});
// Route keys remain stable when administrators rename or move a menu.
const contextualLinks = [
  ["/customers/bulk-import", "Bulk import and migration", "clients"],
  ["/customers/turbo-boost", "Turbo Boost", "clients"],
  ["/customer-retention", "Customer Retention & Win-Back", "clients"],
  ["/finance/journal", "Accounting journal", "accounting"],
  ["/field/tasks", "Field dispatch", "support"],
  ["/support/noc", "Smart NOC & Live Chat", "support"],
  ["/settings/nocode-studio", "No-Code ERP Master Studio", "settings"],
  ["/storage-governance", "Storage & Backup", "settings"],
  ["/settings/mobile-presentation", "Mobile app settings", "settings"],
  ["/settings/network-connectors", "Network & Connectors", "settings"],
  ["/settings/attendance-shifts", "Shift settings", "hr"],
  ["/settings/disaster-recovery", "Disaster recovery", "reports"],
  ["/btrc/settings", "BTRC settings", "reports"],
  ["/network/accounting", "BTRC accounting", "reports"],
  ["/reports/btrc-dis", "BTRC Monthly DIS Report", "reports"],
  ["/reports/btrc-client-detail", "BTRC detailed client report", "reports"],
  ["/reports/btrc-upstream", "BTRC monthly upstream report", "reports"],
  ["/reports/btrc-ip-log", "Cloud IP log report", "reports"],
  ["/reports/btrc-traffic-graph", "BTRC traffic graph", "reports"],
] as const;
for(const [path,name] of contextualLinks) allRoutes.set(routeKey(path),{path,name});
export const destinations=Object.fromEntries(allRoutes);
function seedMenu(){
  const categoryIcons:Record<string,string>={
    "/":"home","/payments":"money","/modules/sms":"support","/customers":"people","/billing/list":"money","/modules/hr-payroll":"people",
    "/network":"network","/branches":"network","/support":"support","/modules/bandwidth-buy":"chart",
    "/modules/inventory":"menu","/modules/accounting":"money","/modules/reports":"chart","/modules/settings":"settings"
  };
  const visit=(items:NavItem[],prefix:string):UiNavItem[]=>items.map((item,i)=>{
    const key=item.menuKey??prefix+"."+(item.catalogIndex??i);
    if(item.to==="/modules/inventory"&&item.children){
      return {key,label:label(item.label,item.bn),icon:"menu",routeKey:null,visible:true,children:visit(item.children,key)};
    }
    if(item.to==="/network"&&item.children){
      return {key,label:label(item.label),icon:"network",routeKey:null,visible:true,children:networkSections.map(section=>({
        key:section.key,label:label(section.label,section.bn),icon:"menu",routeKey:null,visible:true,
        children:section.items.map(link=>({key:link.key,label:label(link.label,link.bn),icon:"link",routeKey:routeKey(link.to),visible:true,children:[]}))
      }))};
    }
    return {key,label:label(item.label,item.bn),icon:categoryIcons[item.to] || "link",routeKey:routeKey(item.to),visible:true,children:visit(item.children||[],key)};
  });
  const roots=navGroups.flatMap((group,i)=>visit(group.items,"nav"+i));
  const parents:Record<string,string>={
    settings:"/modules/settings",clients:"/customers",branch:"/branches",billing:"/billing/list",
    support:"/support",inventory:"/modules/inventory",hr:"/modules/hr-payroll",reports:"/modules/reports",accounting:"/modules/accounting"
  };
  for(const [path,name,group] of contextualLinks){
    const parent=roots.find(item=>item.routeKey===routeKey(parents[group]));
    const key=routeKey(path);
    parent?.children.push({key:"link."+key,label:label(name),icon:"link",routeKey:key,visible:true,children:[]});
  }
  const branch=roots.find(item=>item.routeKey==="branches");
  branch?.children.push(...visit(branchContextualLinks,branch.key));
  // These nodes are visibility/capability metadata for Collector context links.
  // PublishedMenu deliberately omits their routes from the sidebar.
  const settings=roots.find(item=>item.routeKey==="modules-settings");
  for(const link of networkContextualLinks)settings?.children.push({key:link.key,label:label(link.label,link.bn),icon:"link",routeKey:routeKey(link.to),visible:true,children:[]});
  return roots;
}
// Stable capability keys from the former duplicate shortcuts. These are
// policy aliases only and never create links or dictate placement.
const retired:Record<string,string[]>={
 "modules-inventory":["nav0.8","nav0.8.0"],
 "network":["nav0.4"],"network-packet-loss":["nav0.4.4.3"],
 "network-devices":["nav0.4.7"],"modules-mikrotik-telemetry-live":["nav0.4.4.1"],
 "network-collector":["nav0.4.settings","nav0.4"],"network-collector-ubuntu":["nav0.4.settings","nav0.4"],
 "network-ip-management":["nav0.4.settings","nav0.4"],"settings-upstream-failover":["nav0.4.settings","nav0.4"],
 "payments":["nav0.11.5","nav0.11.14","nav0.12"],"settings-payments":["nav0.11.14","nav0.12"],"settings-customizer":["nav0.11.15"],
 "security-geofence":["nav0.11.16"],settings:["nav0.11.17"],"settings-master":["nav0.11.0","nav0.11.17"],"configuration-package":["nav0.11.18"],
 "modules-mikrotik":["nav0.11.19","nav0.13","nav0.4.4.0"],"settings-billing-grace":["nav0.11.20"],
 "modules-olts":["nav0.14","nav0.4.5.4"],"modules-switches":["nav0.4.6.0"],
 "network-olt-router-discovery":["nav0.4.5.6","nav0.4.6.1"],"modules-sms":["nav0.15"]
};
export const defaultMenuAliases=menuAliases(seedMenu(),retired);
export function defaultMenu(){return billingSidebarMenu(seedMenu());}
export const widgetKeys="attendance clients today month due status expiry weak tickets expenses sms history latency zones approval requests hrm stock switches modules collections support pending-clients top-unpaid-clients".split(" ");
export const iconText:Record<string,string>={menu:"◦",people:"♙",chart:"▥",money:"৳",network:"⌘",support:"✉",settings:"⚙",home:"⌂",link:"↗"};
export const pageKeys=Object.keys(destinations);
export const fonts=["system-ui","Arial","Inter","Roboto","Nirmala UI","Georgia","Verdana"];
export function imageUrl(mode:string,id:string|null,fallback:string){return mode==="uploaded"&&id?"/ui-assets/"+id:mode==="builtin"?fallback:"";}
export const capability=(kind:string,key:string,verb="view")=>"ui.resource."+kind+"."+key+"."+verb;
export type PublicUi={revision:number;branding:UiConfig["branding"];theme:UiConfig["theme"]};
export type StaffUi=PublicUi & {customNav:boolean} & Pick<UiConfig,"navigation"|"widgets"|"actions"|"tables"|"helpLocations"|"appearanceOverrides"|"billReceiveDesign">;


export function loginIdentity(brand:UiBrand|null|undefined, language:"en"|"bn"){
 const company=brand?.companyName?.trim() || "JupiterBD ERP";
 const title=brand?.loginTitleDisplay==="hidden" ? "" : brand?.loginTitleDisplay==="custom" ? brand.loginTitle?.[language]?.trim() || company : company;
 const logo=brand?.loginLogoMode==="hidden" ? "" : brand?.loginLogoMode==="uploaded"
   ? imageUrl("uploaded",brand.loginLogoAsset??null,"")
   : imageUrl(brand?.logoMode??"builtin",brand?.logoAsset??null,"/jupiter-logo.svg?v=20261122-ref");
 return {title,logo};
}
