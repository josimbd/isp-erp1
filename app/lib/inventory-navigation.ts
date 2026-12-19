// Menu identity retains the existing permission/bookmark path. The visible
// workspace URL is separate so all six entries open the corresponding tab.
export const inventoryWorkspace = "/modules/inventory";
export const inventoryPanels = [
  {id:"overview",label:"Overview & Stock",bn:"সারসংক্ষেপ ও স্টক",menuKey:"inventory.overview",policyPath:inventoryWorkspace+"?tab=overview"},
  {id:"pos",label:"Fast POS",bn:"দ্রুত POS",menuKey:"link.inventory-pos",policyPath:"/inventory/pos"},
  {id:"catalog",label:"Industry Catalog (25)",bn:"২৫-ইন্ডাস্ট্রি ক্যাটালগ",menuKey:"nav0.8.0",policyPath:"/inventory/industry"},
  {id:"stock",label:"Stock-In & Serials",bn:"স্টক ও সিরিয়াল",menuKey:"inventory.stock-serials",policyPath:inventoryWorkspace},
  {id:"vendors",label:"Vendors & Suppliers",bn:"ভেন্ডর ও সরবরাহকারী",menuKey:"inventory.vendors",policyPath:"/inventory/vendors"},
  {id:"settings",label:"Inventory Settings",bn:"ইনভেন্টরি সেটিংস",menuKey:"inventory.enterprise-setup",policyPath:inventoryWorkspace+"?tab=settings"},
] as const;
export type InventoryPanel = typeof inventoryPanels[number]["id"];
export type InventoryPanelFlags = Readonly<Partial<Record<InventoryPanel,boolean>>>;
export const inventoryPanelHref=(panel:InventoryPanel)=>inventoryWorkspace+"?tab="+panel;
export const inventoryPanelEnabled=(flags:InventoryPanelFlags,panel:InventoryPanel)=>flags[panel]===true;
export const inventoryPanelPolicyKey=(path:string)=>path.replace(/^\//,"").replace(/[^a-zA-Z0-9_.:-]/g,"-");
export function inventoryPanelAtLocation(pathname:string,search:string):InventoryPanel|undefined{
  const path=pathname.replace(/\/$/,"");
  if(path===inventoryWorkspace){
    const tab=new URLSearchParams(search).get("tab");
    return inventoryPanels.find(panel=>panel.id===tab)?.id??"overview";
  }
  return inventoryPanels.find(panel=>panel.policyPath===path)?.id;
}
