import {translateText} from "../locales";
import type { UiNavItem } from "./ui-types";

// Menu identities only. Bookmarks still reach the original HTTP routes, queries and fragments.
export function canonicalRoute(route: string): string {
  switch (route) {
    case "network-packet-loss-targets": return "network-packet-loss";
    case "network-olt-topology-details": return "network-ftth-gis";
    case "modules-network": return "network-olt-router-discovery";
    case "modules-network-router-topology":
    case "network-olt-router-discovery-router-topology": return "network-router-topology";
    case "modules-mikrotik-telemetry-setup-mikrotik-agent-setup": return "modules-mikrotik-telemetry-setup";
    case "modules-mikrotik-telemetry-live-mikrotik-operations": return "modules-mikrotik-telemetry-live";
    case "sms-management": return "sms-management";
    default: return route;
  }
}

export type MenuAliases = Record<string, string[]>;

// These open from links inside Branch & POPs. Their nodes stay for saved role grants.
const branchPageRoutes=new Set(["pop-package","pop-add","pop-list","pop-funding","pop-payments","pop-settlement","pop-notice","finance-reseller-wallets"]);
export function isRetiredSidebarRoute(route:string|null){
  const key=route&&canonicalRoute(route);
  return key==="modules-mikrotik-telemetry-live"||key==="modules-mikrotik-telemetry-setup"||
    key==="network-ip-management"||key==="settings-upstream-failover"||
    key==="modules-purchase"||key==="modules-assets"||key==="modules-sales-service"||
    branchPageRoutes.has(key??"");
}
export const isRetiredInventoryRoute=(key:string|null)=>key==='modules-purchase'||key==='modules-assets'||key==='modules-sales-service';

/** Order the six workspace entries while preserving saved visibility and keys. */
export function inventorySuiteMenu(items:UiNavItem[],defaults:UiNavItem[]):UiNavItem[]{
 const source=canonicalMenu(items),seed=defaults.find(n=>n.children.some(child=>child.key==='inventory.stock-serials'));
 if(!seed)return source;
 const root=menuNodes(source).find(n=>n.key===seed.key)??menuNodes(source).find(n=>n.routeKey==='modules-inventory');
 if(!root)return source;
 const oldNodes=menuNodes(root.children);
 const visible=new Map<UiNavItem,boolean>();
 function record(items:UiNavItem[],ancestorsOn:boolean){
   for(const item of items){const shown=ancestorsOn&&item.visible===true;visible.set(item,shown);record(item.children,shown);}
 }
 record(root.children,root.visible);
 const external=menuNodes(source).filter(n=>n!==root&&!oldNodes.includes(n));
 const rootWasStock=root.routeKey==='modules-inventory';
 root.routeKey=null;
 root.children=seed.children.flatMap(target=>{
   const direct=oldNodes.find(n=>n.key===target.key||n.routeKey===target.routeKey||
     target.key==='inventory.enterprise-setup'&&n.routeKey==='settings-enterprise-control');
   const saved=direct??(target.routeKey==='modules-inventory'&&rootWasStock
     ? {...target,visible:root.visible}
     : undefined);
   // A saved entry in another group keeps its position and any explicit OFF.
   if(!saved&&target.routeKey&&external.some(n=>n.routeKey===target.routeKey))return [];
   return [{...target,key:saved?.key??target.key,visible:root.visible&&(direct?visible.get(direct)===true:saved?.visible??target.visible),children:[]}];
 });
 return canonicalMenu(source);
}

// Explicitly approved additions to older published menus. A historical alias
// without a current node indicates an intentional removal, not a new feature.
export const addedMenuDestinations = [
  "network-optical-distribution", "network-cache-server", "settings-cache-server",
  "settings-cache-licenses", "settings-cache-enrollment", "payments-transfers", "finance-controls",
] as const;
export function adoptMenuDestinations(items:UiNavItem[],defaults:UiNavItem[],aliases:MenuAliases={}):UiNavItem[]{
  if(!items.length)return items;
  const roots=canonicalMenu(items), seeds=menuNodes(defaults);
  const existing=menuNodes(roots);
  const effective=new Map<UiNavItem,boolean>();
  function record(nodes:UiNavItem[],inherited=true){
    for(const node of nodes){
      const visible=inherited&&node.visible;
      effective.set(node,visible);
      record(node.children,visible);
    }
  }
  record(roots);
  const find=(key:string)=>existing.find(n=>n.key===key);
  const network=find("nav0.4");
  const targets:Record<typeof addedMenuDestinations[number],UiNavItem|undefined>={
    "network-optical-distribution":find("nav0.4.maps")??network,
    "network-cache-server":network,
    "settings-cache-server":find("nav0.11"),
    "settings-cache-licenses":find("nav0.11"),
    "settings-cache-enrollment":find("nav0.11"),
    "payments-transfers":find("nav0.2"),
    "finance-controls":find("nav0.9"),
  };
  for(const route of addedMenuDestinations){
    const seed=seeds.find(n=>n.routeKey===route),parent=targets[route];
    if(!seed||!parent||aliases[route]?.length||existing.some(n=>n.routeKey===route||n.key===seed.key))continue;
    const added={...seed,visible:effective.get(parent)===true&&seed.visible,children:[]};
    if(route==="network-cache-server")roots.push(added);
    else parent.children.push(added);
  }
  return canonicalMenu(roots);
}

// Rehome the existing network destinations without discarding saved labels, keys,
// hidden ancestors or unrelated menus. New network entry points are additive.
export function networkMenu(items:UiNavItem[],defaults:UiNavItem[]):UiNavItem[]{
  const source=canonicalMenu(items),seed=defaults.find(n=>n.key==="nav0.4");
  // Adopt the new sibling only in layouts containing the former combined settings.
  // A hidden, renamed or explicitly positioned item retains its original policy.
  const present=menuNodes(source);
  const inactivePending=menuNodes(defaults).find(n=>n.routeKey==="customers-inactive-pending");
  if(inactivePending&&!present.some(n=>n.routeKey===inactivePending.routeKey||n.key===inactivePending.key)){
    const clients=present.find(n=>n.key==="nav0.1")??present.find(n=>n.routeKey==="customers"&&n.children.length>0);
    if(clients)clients.children.push({...inactivePending,children:[]});
  }
  const master=menuNodes(defaults).find(n=>n.routeKey==="settings-master");
  if(master&&!present.some(n=>n.routeKey===master.routeKey||n.key===master.key)){
    const parent=present.find(n=>n.children.some(child=>child.routeKey==="settings"));
    const siblings=parent?.children??source;
    const index=siblings.findIndex(n=>n.routeKey==="settings");
    if(index!==-1)siblings.splice(index+1,0,{...master,visible:siblings[index].visible&&master.visible,children:[]});
  }
  if(!seed)return source;
  const sourceNodes=menuNodes(source);
  const oldRoot=sourceNodes.find(n=>n.key===seed.key)??sourceNodes.find(n=>n.routeKey==="network"&&n.children.length>0);
  if(!oldRoot)return source;
  const rootKey=oldRoot.key;
  const settingsSeed=defaults.find(n=>n.routeKey==="modules-settings");
  const relocated=new Set(["network-collector-ubuntu","network-collector","network-ip-management","settings-upstream-failover"]);
  const expected=new Set([...menuNodes(seed.children).flatMap(n=>n.routeKey?[n.routeKey]:[]),...relocated]);
  const byRoute=new Map<string,UiNavItem>();
  const folderVisibility=new Map<string,boolean>();
  let rootVisible=oldRoot.visible;
  function collect(nodes:UiNavItem[],visible=true){
    for(const n of nodes){
      const shown=visible&&n.visible;
      if(n.key===rootKey)rootVisible=shown;
      if(!n.routeKey)folderVisibility.set(n.key,shown);
      if(n.routeKey&&expected.has(n.routeKey))byRoute.set(n.routeKey,{...n,visible:shown,children:[]});
      collect(n.children,shown);
    }
  }
  collect(source);
  const newRoutes=new Set(["network-devices","network-vpn-nodes","network-collector","network-collector-ubuntu"]);
  const destination=(n:UiNavItem)=>{
    if(!n.routeKey)return null;
    const saved=byRoute.get(n.routeKey);
    const oldFolder=["network-devices","network-vpn-nodes"].includes(n.routeKey)?"nav0.4.devices":"nav0.4.settings";
    return saved?{...saved,key:saved.key===rootKey?n.key:saved.key}:newRoutes.has(n.routeKey)?{...n,visible:rootVisible&&folderVisibility.get(oldFolder)!==false}:null;
  };
  const sections=seed.children.map(section=>({
    ...section,
    // Section names describe the owner-selected workspace structure. Child names
    // and their resource identities retain the published installation settings.
    children:section.children.flatMap(n=>{const saved=destination(n);return saved?[saved]:[];})
  }));
  const extraLinks:UiNavItem[]=[];
  function extras(nodes:UiNavItem[],visible:boolean){
    for(const n of nodes){
      const shown=visible&&n.visible;
      if(n.routeKey&&!expected.has(n.routeKey))extraLinks.push({...n,visible:shown,children:[]});
      extras(n.children,shown);
    }
  }
  extras(oldRoot.children,rootVisible);
  sections.find(n=>n.key==="nav0.4.devices")?.children.push(...extraLinks);
  const settingsLinks=settingsSeed?.children.filter(n=>n.routeKey&&relocated.has(n.routeKey))
    .flatMap(n=>{const saved=destination(n);return saved?[saved]:[];})??[];
  function strip(nodes:UiNavItem[]):UiNavItem[]{
    return nodes.flatMap(n=>{
      if(n.key===rootKey)return [{...n,routeKey:null,children:sections}];
      const children=strip(n.children);
      if(n.routeKey&&expected.has(n.routeKey))return children;
      if(n.routeKey==="modules-settings"||n.key===settingsSeed?.key)return [{...n,children:[...children,...settingsLinks]}];
      return [{...n,children}];
    });
  }
  const result=strip(source);
  if(settingsLinks.length&&settingsSeed&&!menuNodes(result).some(n=>n.routeKey==="modules-settings"||n.key===settingsSeed.key))
    result.push({...settingsSeed,routeKey:null,children:settingsLinks});
  return canonicalMenu(result);
}

export function menuNodes(items: UiNavItem[]): UiNavItem[] {
  return items.flatMap((item) => [item, ...menuNodes(item.children)]);
}

// The first occurrence owns the destination and its configured position.
// When duplicate folders contain different children, retain both sets.
export function canonicalMenu(items: UiNavItem[]): UiNavItem[] {
  const byKey = new Map<string, UiNavItem>();
  const byRoute = new Map<string, UiNavItem>();
  const roots: UiNavItem[] = [];
  const hiddenOccurrences = new Set<UiNavItem>();
  function visit(
    nodes: UiNavItem[],
    parent: UiNavItem | undefined,
    inherited: boolean,
  ) {
    for (const entry of nodes) {
      const bn=entry.label.bn;
      const corrected=/à[¦§]/.test(bn)||bn===entry.label.en?translateText(entry.label.en,"bn"):bn;
      const source={...entry,label:{...entry.label,bn:corrected},routeKey:entry.routeKey?canonicalRoute(entry.routeKey):entry.routeKey};
      let node =
        byKey.get(source.key) ||
        (source.routeKey ? byRoute.get(source.routeKey) : undefined);
      const visible = inherited && source.visible === true;
      if (!node) {
        node = { ...source, children: [] };
        (parent ? parent.children : roots).push(node);
      } else if (!visible || hiddenOccurrences.has(node)) {
        node.visible = false;
      }
      if (!visible) hiddenOccurrences.add(node);
      byKey.set(source.key, node);
      if (source.routeKey) byRoute.set(source.routeKey, node);
      visit(source.children, node, visible);
    }
  }
  visit(items, undefined, true);
  return roots;
}

// Retired keys can still carry an administrator's role or central policy.
export function menuAliases(
  items: UiNavItem[],
  previous: MenuAliases = {},
): MenuAliases {
  const aliases = new Map<string,Set<string>>();
  for(const [route,keys] of Object.entries(previous)){
    const key=canonicalRoute(route);aliases.set(key,new Set([...(aliases.get(key)??[]),...keys]));
  }
  function visit(nodes:UiNavItem[],folders:string[]=[]){
    for(const n of nodes){
      if(n.routeKey){
        const route=canonicalRoute(n.routeKey),keys=aliases.get(route)||new Set<string>();
        keys.add(n.key);for(const key of folders)keys.add(key);
        aliases.set(route,keys);
      }
      visit(n.children,[...folders,n.key]);
    }
  }
  visit(items);
  return Object.fromEntries(
    [...aliases].map(([route, keys]) => [route, [...keys]]),
  );
}

/** Promote existing payment navigation without resurrecting a saved OFF or duplicating it in Settings. */
export function paymentsSuiteMenu(items:UiNavItem[],defaults:UiNavItem[]):UiNavItem[]{
 const seed=defaults.find(x=>x.routeKey==="payments");if(!seed)return items;
 const seedLabel=seed.label;
 const source=canonicalMenu(items);let saved:UiNavItem|undefined;
 function strip(nodes:UiNavItem[],visible=true):UiNavItem[]{return nodes.flatMap(n=>{const v=visible&&n.visible;if(n.routeKey==="payments"||n.routeKey==="settings-payments"){if(!saved||n.routeKey==="payments")saved={...n,routeKey:"payments",label:n.routeKey==="settings-payments"&&n.label.en==="Payment Gateways"?seedLabel:n.label,visible:v,children:[]};return strip(n.children,v);}return [{...n,children:strip(n.children,v)}];});}
 const result=strip(source);if(saved)result.push(saved);else result.push({...seed,visible:false,children:[]});return result;
}

/** Keep the previous resource key/ancestor deny and published label overrides.
 * A missing SMS entry in an explicitly saved menu is not permission to show it. */
export function smsSuiteMenu(items:UiNavItem[],defaults:UiNavItem[]):UiNavItem[]{
 const seed=defaults.find(n=>n.routeKey==="modules-sms");if(!seed)return items;
 let saved:UiNavItem|undefined;
 const strip=(nodes:UiNavItem[],parentOn=true):UiNavItem[]=>nodes.flatMap(n=>{
  const visible=parentOn&&n.visible;
  if(n.routeKey==="modules-sms"){
   if(!saved)saved={...n,visible,label:n.label.en==="SMS Service"?seed.label:n.label,icon:seed.icon,children:[]};
   return strip(n.children,visible);
  }
  return [{...n,children:strip(n.children,visible)}];
 });
 const result=strip(canonicalMenu(items));if(saved)result.push(saved);else result.push({...seed,visible:false,children:[]});
 return result;
}

/** Give saved layouts the Branch & POPs sub-menus in order. Saved keys, custom
 * names, hidden items and items the owner moved elsewhere stay as they are. */
export function branchSuiteMenu(items:UiNavItem[],defaults:UiNavItem[]):UiNavItem[]{
 const source=canonicalMenu(items),seed=defaults.find(n=>n.routeKey==="branches");
 const root=menuNodes(source).find(n=>n.routeKey==="branches");
 if(!seed||!root)return source;
 const all=menuNodes(source),own=menuNodes(root.children),wallet=all.find(n=>n.routeKey==="finance-reseller-wallets");
 const suite=seed.children.filter(n=>!isRetiredSidebarRoute(n.routeKey)).flatMap(target=>{
  const same=(n:UiNavItem)=>n.key===target.key||n.routeKey===target.routeKey,saved=own.find(same);
  if(saved)return [{...saved,label:saved.label.en==="Package Tariff Matrix"?target.label:saved.label}];
  if(all.some(same))return [];
  const shown=target.routeKey!=="pop-wallets"||!wallet||wallet.visible;
  return [{...target,visible:root.visible&&target.visible&&shown,children:[]}];
 });
 const used=new Set(suite.map(n=>n.key));
 root.children=[...suite,...root.children.filter(n=>!used.has(n.key))];
 return source;
}

/** Keep Branch & POPs next to Billing in saved and default menus. */
export function billingSidebarMenu(items: UiNavItem[]): UiNavItem[] {
  const roots = canonicalMenu(items);
  const branchIndex = roots.findIndex(n => n.routeKey === "branches");
  if (branchIndex < 0 || !roots.some(n => n.routeKey === "billing-list")) return roots;
  const [branch] = roots.splice(branchIndex, 1);
  roots.splice(roots.findIndex(n => n.routeKey === "billing-list") + 1, 0, branch);
  return roots;
}
