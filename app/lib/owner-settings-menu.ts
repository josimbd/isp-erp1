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
