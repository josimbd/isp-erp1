import type {UiNavItem} from "../../app/lib/ui-types"

export const sidebarMenuConfig = [
  {id:"overview",en:"Overview",bn:"সারসংক্ষেপ"},
  {id:"clients",en:"Client & POP",bn:"গ্রাহক ও পপ",settings:{en:"Client & POP Settings",bn:"গ্রাহক ও পপ সেটিংস"}},
  {id:"billing",en:"Billing & Accounts",bn:"বিল ও হিসাব",settings:{en:"Billing & Payment Settings",bn:"বিল ও পেমেন্ট সেটিংস"}},
  {id:"network",en:"Network & NOC",bn:"নেটওয়ার্ক ও এনওসি",settings:{en:"Network & Router Settings",bn:"নেটওয়ার্ক ও রাউটার সেটিংস"}},
  {id:"communication",en:"Communication & HR",bn:"যোগাযোগ ও মানবসম্পদ",settings:{en:"SMS, WhatsApp & HR Settings",bn:"এসএমএস, হোয়াটসঅ্যাপ ও মানবসম্পদ সেটিংস"}},
  {id:"system",en:"System & Master Control",bn:"সিস্টেম ও মাস্টার নিয়ন্ত্রণ"},
] as const


// Workspace tabs reuse the already-projected module route identity. No new
// menu grant, ancestor bypass, or duplicated destination is introduced.
export const bandwidthSidebarMenus = [
  {routeKey:"modules-bandwidth-buy",path:"/modules/bandwidth-buy",en:"Bandwidth Buy",bn:"ব্যান্ডউইথ ক্রয়",panels:[
    {tab:"items",en:"Item",bn:"আইটেম"},
    {tab:"categories",en:"Item Category",bn:"আইটেম ক্যাটাগরি"},
    {tab:"providers",en:"Provider",bn:"প্রোভাইডার"},
    {tab:"bills",en:"Purchase Bill",bn:"ক্রয় বিল"}
  ]},
  {routeKey:"modules-bandwidth-sale",path:"/modules/bandwidth-sale",en:"Bandwidth Sale",bn:"ব্যান্ডউইথ বিক্রয়",panels:[
    {tab:"pops",en:"POP",bn:"পপ"},
    {tab:"invoices",en:"Sales Invoice",bn:"বিক্রয় ইনভয়েস"},
    {tab:"collections",en:"Bill Collection",bn:"বিল আদায়"},
    {tab:"recurring",en:"Recurring Invoice",bn:"রিকরিং ইনভয়েস"}
  ]}
] as const;

type Group = typeof sidebarMenuConfig[number]["id"]
type Catalog = Readonly<Record<string,{path:string}>>
type Bucket = {items:UiNavItem[],settings:UiNavItem[]}

export function moduleFor(href:string):Group {
  const path=href.split(/[?#]/,1)[0]
  if(path==="/")return "overview"
  if(path==="/network/online-clients")return "clients"
  if(/^\/(?:customers?|clients?|branches|pop|customer-retention|configuration|modules\/(?:configuration|client-portal-manage|vas)|settings\/list-layout\/clients)(?:\/|$)/.test(path))return "clients"
  if(/^\/(?:billing|payments?|finance|inventory|modules\/(?:inventory|accounting|expense|income|daily-account|reports)|settings\/(?:automatic-activity|payments|invoice-brand|billing-grace|list-layout\/billing))(?:\/|$)/.test(path))return "billing"
  if(/^\/(?:network|btrc|reports\/btrc[^/]*|storage-governance|backup-settings|modules\/(?:mikrotik|olts|switches|bandwidth-buy|bandwidth-sale)|settings\/(?:disaster-recovery|network-connectors|upstream-failover))(?:\/|$)/.test(path))return "network"
  if(/^\/(?:support|field|portal-notices|security-geofence|settings\/(?:attendance-shifts|sms-management)|modules\/(?:hr[^/]*|staff|leave|events|affiliation|tasks|sms|whatsapp))(?:\/|$)/.test(path))return "communication"
  return "system"
}

// Input is the staff projection, never the default catalog. Preserve persisted keys,
// aliases, labels, route targets, child order and the five contextual Network workspaces.
export function groupSidebar(items:UiNavItem[], sections:UiNavItem[], destinations:Catalog) {
  const buckets=new Map<Group,Bucket>()
  for(const {id} of sidebarMenuConfig)buckets.set(id,{items:[],settings:[]})
  const link=(n:UiNavItem)=>n.routeKey?destinations[n.routeKey]?.path:undefined
  function identify(node:UiNavItem):Group|undefined {
    if(!node.visible)return
    const href=link(node)
    if(href)return moduleFor(href)
    for(const child of node.children){const id=identify(child);if(id)return id}
  }
  function place(node:UiNavItem,section:boolean,parent?:{id:Group,settings:boolean,children:UiNavItem[]}){
    if(!node.visible)return
    const href=link(node), id=identify(node)
    if(!id)return
    const settings=id!=="system"&&id!=="overview"&&(section||
      !!href&&(/^\/(?:settings|configuration|btrc\/settings|backup-settings|storage-governance)(?:\/|$)/.test(href)
      ||href==="/modules/configuration"||href==="/security-geofence"||href==="/modules/inventory?tab=settings"))
    const copy:UiNavItem={...node,children:[]}
    for(const child of node.children)place(child,section,{id,settings,children:copy.children})
    if(!href&&!copy.children.length)return
    const bucket=buckets.get(id)!
    const list=parent&&parent.id===id&&parent.settings===settings?parent.children:settings?bucket.settings:bucket.items
    list.push(copy)
  }
  items.forEach(n=>place(n,false))
  sections.forEach(n=>place(n,true))
  return sidebarMenuConfig.flatMap(group=>{
    const {items,settings}=buckets.get(group.id)!
    if("settings" in group && settings.length)items.push({key:"section."+group.id+".settings",
      routeKey:null,label:group.settings,icon:"settings",visible:true,children:settings})
    return items.length?[{...group,items}]:[]
  })
}

