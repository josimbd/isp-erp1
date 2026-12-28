import type {InventoryPanel} from "../lib/inventory-navigation";

const icons:Record<InventoryPanel|"root",string>={
  root:"M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4m-9 4v10",
  overview:"M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6",
  pos:"M2 4h3l2 10h11l3-7H6m3 12h.01m8 0h.01",
  catalog:"M12 6v14m0-14C9 4 6 4 3 5v13c3-1 6-1 9 2 3-3 6-3 9-2V5c-3-1-6-1-9 1z",
  stock:"M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4m-9 4v10M7 5l10 4",
  vendors:"M3 6h12v11H3zM15 9h4l2 3v5h-6M7 19h.01m11 0h.01",
  settings:"M4 7h16M4 12h16M4 17h16M8 5v4m8 1v4m-6 1v4",
};
export function InventoryMenuIcon({panel}:{panel:InventoryPanel|"root"}){
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d={icons[panel]}/></svg>;
}
