export const titlePositions = ["left","center","right"] as const;
export type TitlePosition = typeof titlePositions[number];
export type SharedDashboardLayout = { order:string[]; extras:string[]; revision:string; topMenu?:TopMenuId[]; attendanceTitlePosition?:TitlePosition };

export const defaultDashboardLayout:SharedDashboardLayout = {order:[],extras:[],revision:""};
export const topMenuItems = [
  {id:"routers",label:"Routers Online",to:"/modules/mikrotik"},
  {id:"newClient",label:"New Client",to:"/customers/new"},
  {id:"receive",label:"Quick Receive",to:"/billing/collections"},
  {id:"tickets",label:"Open Ticket",to:"/support"},
  {id:"billingList",label:"Billing List",to:"/billing/list"},
  {id:"customers",label:"Customers",to:"/customers"},
  {id:"onlineClients",label:"Online Clients",to:"/network/online-clients"},
  {id:"olt",label:"OLT Dashboard",to:"/network/olt-dashboard"},
  {id:"inventory",label:"Inventory",to:"/modules/inventory"},
  {id:"reports",label:"Reports",to:"/modules/reports"}
] as const;
export type TopMenuId = (typeof topMenuItems)[number]["id"];
export const defaultTopMenu:TopMenuId[] = ["routers","newClient","receive","tickets"];
const menuIds=new Set<string>(topMenuItems.map(item=>item.id));
function validTopMenu(menu:unknown):boolean {
  return menu===undefined || Array.isArray(menu) && menu.length<=menuIds.size &&
    new Set(menu).size===menu.length && menu.every(id=>typeof id==="string" && menuIds.has(id));
}
export const layoutKey = "dashboard.shared-card-layout";

const standardIds = new Set("attendance clients today month due status expiry weak tickets expenses sms history latency zones approval requests hrm stock switches modules collections support pending-clients top-unpaid-clients".split(" "));
function validList(value:unknown):value is string[] {
  return Array.isArray(value) && value.length<=100 && new Set(value).size===value.length &&
    value.every(id=>typeof id==="string" && (standardIds.has(id) || /^extra:[A-Za-z][A-Za-z0-9 /&()-]{0,63}$/.test(id)));
}
export function isDashboardLayout(value:unknown):value is SharedDashboardLayout {
  if(!value || typeof value!=="object") return false;
  const layout=value as Partial<SharedDashboardLayout>;
  return (layout.attendanceTitlePosition===undefined || titlePositions.includes(layout.attendanceTitlePosition)) && validTopMenu(layout.topMenu) && validList(layout.order) && validList(layout.extras) && layout.extras.every(id=>id.startsWith("extra:") && layout.order!.includes(id)) &&
    typeof layout.revision==="string" && (layout.revision==="" || /^[a-f0-9-]{36}$/.test(layout.revision));
}
export function byDashboardOrder<T>(items:readonly T[],order:readonly string[],id:(item:T)=>string):T[] {
  // Existing team layouts predate the movable attendance card. Start it above their saved cards.
  const keys=order.includes("attendance")?order:["attendance",...order];
  const rank=new Map(keys.map((key,index)=>[key,index]));
  return [...items].sort((a,b)=>(rank.get(id(a))??keys.length)-(rank.get(id(b))??keys.length));
}
export async function readDashboardLayout(db:D1Database) {
  const stored=await db.prepare("SELECT value FROM settings WHERE key=?").bind(layoutKey).first<{value:string}>();
  if(!stored) return defaultDashboardLayout;
  const layout:unknown=JSON.parse(stored.value);
  if(!isDashboardLayout(layout)) throw new Error("Dashboard layout unavailable");
  return layout;
}
