import type {UiNavItem} from "./ui-types";

const ownerRoutes=new Set(["settings-ai-constitution","settings-security-audit-monitor","settings-ai-command-center"]);
const flatten=(items:UiNavItem[]):UiNavItem[]=>items.flatMap(item=>[item,...flatten(item.children)]);

export function ownerSettingsLinks(items:UiNavItem[],defaults:UiNavItem[],owner:boolean):UiNavItem[]{
 if(!owner)return items;
 const known=flatten(items),add=flatten(defaults).filter(item=>item.routeKey&&ownerRoutes.has(item.routeKey)&&
  !known.some(saved=>saved.routeKey===item.routeKey||saved.key===item.key));
 if(!add.length)return items;
 let placed=false;
 function visit(nodes:UiNavItem[],visible:boolean):UiNavItem[]{
  return nodes.flatMap(item=>{
   const shown=visible&&item.visible;
   const current={...item,children:visit(item.children,shown)};
   if(placed||!shown||item.routeKey!=="settings-master")return [current];
   // Keep the published menu and explicit OFF entries intact; adopt only missing owner tools.
   placed=true;
   return [current,...add.map(link=>structuredClone(link))];
  });
 }
 return visit(items,true);
}

/** New release destinations only; a previously saved/removed route is not a new grant. */
export const releaseModuleRoutes=new Set([
 "network-optical-distribution","settings-optical-distribution",
 "network-cache-server","settings-cache-server","settings-cache-licenses","settings-cache-enrollment",
]);
export function releaseModuleLinks(items:UiNavItem[],defaults:UiNavItem[],aliases:Record<string,string[]>={}):UiNavItem[]{
 const result=structuredClone(items);
 const known=flatten(result),seeds=flatten(defaults);
 const missing=(route:string)=>{
  const seed=seeds.find(n=>n.routeKey===route);
  return seed&&!aliases[route]?.length&&!known.some(n=>n.routeKey===route||n.key===seed.key)?structuredClone(seed):undefined;
 };
 function visibleNode(nodes:UiNavItem[],test:(n:UiNavItem)=>boolean):UiNavItem|undefined{
  for(const node of nodes){
   if(!node.visible)continue;
   if(test(node))return node;
   const child=visibleNode(node.children,test);
   if(child)return child;
  }
 }
 const maps=visibleNode(result,n=>n.key==="nav0.4.maps");
 const optical=missing("network-optical-distribution");
 if(maps&&optical)maps.children.push(optical);
 const settings=visibleNode(result,n=>n.routeKey==="modules-settings"||n.key==="nav0.11");
 if(settings)for(const route of ["settings-optical-distribution","settings-cache-server","settings-cache-licenses","settings-cache-enrollment"]){
  const entry=missing(route);if(entry)settings.children.push(entry);
 }
 // Cache is its own operational workspace, not another device-management tab.
 const networkIndex=result.findIndex(n=>n.visible&&n.key==="nav0.4");
 const cache=missing("network-cache-server");
 if(networkIndex>=0&&cache)result.splice(networkIndex+1,0,cache);
 return result;
}
